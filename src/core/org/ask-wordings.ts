/**
 * What a question said before its explanation was put otherwise, kept with the ONE message that asks it.
 *
 * A question that waits is one message. A new explanation of it takes the place of the old one there, as an edit: its id, since when
 * it waits, its choices and what he did with it stay. The words it took the place of are kept here, each once with its time, oldest
 * first (`ThreadReply.wordings`), so no text is ever deleted. They are no messages: no page and no phone is served them
 * (thread-own-marks.ts), nothing counts them, search finds them (search/thread-docs.ts). Kept as
 * messages, each would be one more to open and read beside the question, though only the newest says what is to be decided.
 *
 * The task's own question may stand on a card with no message that asks it (`reportAsk`). The first words of it that go are a message
 * then, read (`stoodUnder`), and the later ones go into the list of that one: one message for a question. Pure.
 */
import type { AskWording } from './thread-reply-fields.js';
import { hisOwnAct, isTold, type ThreadReply } from './thread-requests.js';
import type { Edit } from './thread-requests-edit.js';
import { personsReply } from './thread-answer-facts.js';
import { answerTo } from './thread-said.js';
import { norm, standsIn } from './thread-text-stands.js';

const isWording = (x: unknown): x is AskWording => !!x && typeof x === 'object' && typeof (x as AskWording).text === 'string' && typeof (x as AskWording).at === 'string';
/** A stored list as it may be read. */
export const validWordings = (x: unknown): x is AskWording[] => Array.isArray(x) && x.length > 0 && x.every(isWording);

/** `r` with the wordings `more` beside those it has: each once, the oldest first, and none its own words say. */
export function withWordings<R extends Pick<ThreadReply, 'text' | 'wordings'>>(r: R, more: readonly AskWording[]): R {
  const { wordings: had = [], ...rest } = r, seen = new Set<string>();
  const beside = ({ tldr, ask, options, choices }: AskWording): Omit<AskWording, 'text' | 'at'> => ({ ...(tldr ? { tldr } : {}), ...(ask ? { ask } : {}), ...(options ? { options } : {}), ...(choices ? { choices } : {}) });
  const older = (a: AskWording, b: AskWording): number => a.at.localeCompare(b.at);
  // Words that stood here by themselves are no merge's.
  const all = [...had, ...more].sort((a, b) => Number(!!a.mergeOf) - Number(!!b.mergeOf) || older(a, b)).filter((w) => {
    const its = JSON.stringify(beside(w)), key = norm(w.text) + its;
    return !!norm(w.text) && !seen.has(key) && !!seen.add(key) && (its !== '{}' || !standsIn(w.text, r.text));
  }).sort(older);
  return { ...rest, ...(all.length ? { wordings: all.map((w) => ({ text: w.text, at: w.at, ...beside(w), ...(w.mergeOf ? { mergeOf: w.mergeOf } : {}) })) } : {}) } as R;
}

/** What the message `was` said, whole, as an earlier wording of `now`: with its own short line, and its question's line and choices where `now` has others. */
export function wordingOf(was: Pick<ThreadReply, 'text' | 'at' | 'wordedAt' | 'tldr' | 'ask' | 'options' | 'choices' | 'mergeOf'>, now: Pick<ThreadReply, 'ask' | 'options' | 'choices' | 'tldr'>): AskWording {
  const other = (a: unknown, b: unknown): boolean => a !== undefined && JSON.stringify(a) !== JSON.stringify(b);
  return {
    text: was.text, at: was.wordedAt ?? was.at, ...(was.tldr && was.tldr !== now.tldr ? { tldr: was.tldr } : {}), ...(was.ask && norm(was.ask) !== norm(now.ask ?? '') ? { ask: was.ask } : {}),
    ...(was.options?.length && other(was.options, now.options) ? { options: was.options } : {}), ...(was.choices?.length && other(was.choices, now.choices) ? { choices: was.choices } : {}),
    ...(was.mergeOf ? { mergeOf: was.mergeOf } : {}),
  };
}

/** The message on `e` that asks the question `id`, answered or not: the newest one; on a card with no id, the question it asks. */
export function askingOf(e: Edit, id: string | undefined, waits: (r: ThreadReply) => boolean = () => false): { key: string; name: string } | null {
  let out: { key: string; name: string; at: string } | null = null;
  for (const key of e.keys()) for (const r of e.head(key)!.replies()) {
    if (r.kind === 'ask' && (id ? r.askId === id : waits(r)) && (!out || r.at >= out.at)) out = { key, name: r.name, at: r.at };
  }
  return out;
}

/** The message on `e` that keeps the last words of the question `id`, which no message asks (`stoodUnder`): the newest one, never one a merge made, for that goes with the merge's Undo. */
export function lastWordsOf(e: Edit, id: string): { key: string; name: string } | null {
  return e.keys().flatMap((key) => e.head(key)!.replies().filter((r) => r.stoodUnder === id && !r.mergeOf).map((r) => ({ key, name: r.name }))).pop() ?? null;
}

/**
 * `text` answers a message of his, and no other message holds that answer. It stays a message then: an answer in none is put back as a new
 * one (thread-unrecorded.ts), after the question, which reads as over with it.
 */
export function answersHis(e: Edit, text: string): boolean {
  const others = e.keys().flatMap((key) => e.head(key)!.replies()).filter((r) => norm(r.text) !== norm(text));
  return e.msgs.map((m) => answerTo(m)?.text ?? '').some((said) => !!said.trim() && standsIn(said, text) && !others.some((r) => standsIn(said, r.text)));
}

/** `r` is the first he was told, of it and those `beside` it under one message. What was filed after it says nothing of that, and a piece of the same words, whole or cut short, is no other telling. */
export const toldFirst = (r: Pick<ThreadReply, 'text' | 'filedAt'>, beside: ReadonlyArray<Pick<ThreadReply, 'text' | 'filedAt' | 'told' | 'mergeOf'>>): boolean =>
  beside.every((x) => x.filedAt >= r.filedAt || isTold(x) || !!x.mergeOf || norm(r.text).includes(norm(x.text).replace(/\u2026$/, '').trimEnd()));

/** He acted on something that came on the card at `at` or later: he had the words of then before him. */
export const actedSince = (e: Edit, at: string): boolean => e.keys().some((key) => e.head(key)!.replies().some((r) => r.at >= at && hisOwnAct(r.acted?.how) && !r.acted!.there));

/**
 * The question `r` answers a message of his: its words are the first he was told under that message, or the answer stored there. They may hold more
 * than their question's explanation, so where the question is explained anew they stay a message, his to read till he acts on it or on what
 * came after it. Once such a message stands there the asking after it is no answer: one for a question, however often it is put otherwise.
 */
export function answersWithAsk(e: Edit, key: string, r: ThreadReply): boolean {
  if (answersHis(e, r.text)) return true;
  const head = e.head(key)!, i = head.home(r);
  return i >= 0 && personsReply(e.msgs[i]!) && toldFirst(r, head.replies().filter((x) => x.name !== r.name && head.home(x) === i));
}

/** The message `on` says `was` no more: kept in its list. */
export function keepWording(e: Edit, on: { key: string; name: string }, was: AskWording): void {
  const head = e.head(on.key)!;
  head.set({ replies: head.replies().map((r) => (r.name === on.name ? withWordings(r, [was]) : r)) });
}

/** `t` without the earlier wordings the merge of `from` brought; `stay`: with them as its own, for the question they are of stays with it (thread-unmerge.ts), and so does a message that keeps them where none asks it. */
export function withoutWordingsOf<T extends Held>(t: T, from: string, stay = false): T {
  const own = <W extends { mergeOf?: string }>(w: W): W => { if (w.mergeOf !== from) return w; const { mergeOf: _m, ...rest } = w; return rest as W; };
  const one = (r: ThreadReply): ThreadReply => { const x = stay && r.stoodUnder ? own(r) : r; return its(x) ? withWordings({ ...x, wordings: undefined }, stay ? x.wordings!.map(own) : x.wordings!.filter((w) => w.mergeOf !== from)) : x; };
  const its = (r: ThreadReply): boolean => !!r.wordings?.some((w) => w.mergeOf === from);
  const rest = <H extends object>(h: H): H => {
    const replies = (h as { replies?: ThreadReply[] }).replies;
    return replies?.some((r) => one(r) !== r) ? { ...h, replies: replies.map(one) } : h;
  };
  return { ...t, messages: t.messages.map(rest), ...(t.opener ? { opener: rest(t.opener) } : {}) };
}
/** A card as withoutWordingsOf reads it: its messages and first post, each with its replies (threads-model.ts OrgThread). */
type Held = { messages: ReadonlyArray<object>; opener?: object };

const wordsOf = (w: AskWording): string[] => [w.text, ...(w.ask ? [w.ask] : [])];
/** Every earlier wording kept on a message, for what finds words (search). */
export const wordingsOf = (r: Pick<ThreadReply, 'wordings'>): string[] => (r.wordings ?? []).flatMap(wordsOf);
