/**
 * A decision he settled by a choice, as its asking message keeps it: when, and which one (`acted.pick`: the
 * page must not guess the pick from words, and the thread of a letter or a Board choice otherwise holds only the line
 * "You answered: ..."), or that the answer was given in free words (`how: 'reply'`, `ended`). THE one writer of both (tests/core/org/thread-picked-guard.test.ts): his press and his
 * words on a decision (thread-requests-write.ts), a letter or Board choice he answered (held-thread-model.ts), another
 * pick after it, and one he took back before it went (thread-take-back.ts). No pick is kept where he answered in words of
 * his own, or another task answered for him. One he acknowledged is closed (`how: 'close'`, `ended`), with neither (decision-ack.ts). Pure.
 */
import { choicesIn, choicesOf, type Picked } from './thread-ask-choices.js';
import { isDecisionAck } from './decision-ack.js';
import { BOARD_CHOICE_REF, holdsHeld, liveHeld, markOf, type HeldKind } from './held-marks.js';
import { decisionNamedIn, decisionReply, hisOwnMessage, mayAnswer, personsReply } from './thread-answer-facts.js';
import { eachOption, optionOf, pickOf, type RepickThread } from './thread-repick.js';
import { answeredByHim, askStands, validReplies, type ThreadReply } from './thread-requests.js';
import type { ThreadMessage } from './thread-message-types.js';
import type { OrgThread } from './thread-types.js';

/**
 * The asking message `r`, settled at `at`: by the choice `pick`, or (none) by an answer in words, whichever door it came
 * through: a letter must not keep a choice with no pick, nor a card asked on the thread the mark of the old rules.
 * Not `his`: another task answered in his place, so neither his pick nor his words are said.
 */
export function choseOn(r: ThreadReply, at: string, pick: Picked | undefined, his = true): ThreadReply {
  return { ...r, acted: pick || !his ? { at, how: 'choice', ...(pick ? { pick: { ...(pick.id ? { id: pick.id } : {}), label: pick.label, ...(pick.each ? { each: pick.each } : {}) } } : {}) } : { at, how: 'reply', ended: true } };
}

/**
 * The asking message `r`, closed by his Acknowledge at `at`: he picked nothing and said nothing. `close` is an act every release
 * knows and ends the question by; `ended` with it says he did it on that very question, which a close of its card never writes.
 */
export const ackedOn = (r: ThreadReply, at: string): ThreadReply => ({ ...r, acted: { at, how: 'close', ended: true } });
/** `r` ended by his Acknowledge of it. Pure. */
export const ackedWithoutPick = (r: { acted?: { how?: string; ended?: true } }): boolean => r.acted?.how === 'close' && !!r.acted.ended;

const bare = ({ id, label }: Picked): Picked => ({ ...(id ? { id } : {}), label });
/** The choice of `r` with this label, or the several it names. A letter and a Board choice (no labels of their own) take one alone. */
function labelled(r: ThreadReply, label: string | undefined): Picked | undefined {
  const choices = label === undefined ? [] : choicesOf(r), one = choices.find((c) => c.label === label);
  if (one || label === undefined || !r.options?.length) return one;
  const each = eachOption(label, r.options);
  return each.length > 1 ? { label, each: each.map((l) => bare(choices.find((c) => c.label === l)!)) } : undefined;
}

/** The same, `r` settled by a choice already with no word of which one: when it was stays. */
export const pickAdded = (r: ThreadReply, at: string, pick: Picked): ThreadReply => choseOn(r, r.acted?.at ?? at, pick.id ? pick : labelled(r, pick.label) ?? pick);

/** The choice of `r` his message `m` is, alone or with words of his under it; of his chat words, the one the agent quoted (optionOf). */
export const pickedIn = (r: ThreadReply, m: Pick<ThreadMessage, 'text' | 'delivery' | 'onQuestion' | 'beside'>): Picked | undefined =>
  (personsReply(m) ? labelled(r, optionOf(m, choicesOf(r).map((c) => c.label), r.ask)) : undefined);

/** The asking message `r` settled by his message `m`: the choice it names is his pick. */
export const settledBy = (r: ThreadReply, m: Pick<ThreadMessage, 'at' | 'text' | 'delivery' | 'onQuestion' | 'beside'>): ThreadReply => (isDecisionAck(m.text) && personsReply(m) ? ackedOn(r, m.at) : choseOn(r, m.at, pickedIn(r, m), personsReply(m)));

/** `t` with each reply as `f` gives it; `t` itself when none changed. Pure. */
export const withReplies = (t: OrgThread, f: (r: ThreadReply) => ThreadReply): OrgThread => {
  const on = <T extends { replies?: ThreadReply[] }>(h: T): T => { const next = h.replies?.map(f); return next?.some((r, i) => r !== h.replies![i]) ? { ...h, replies: next } : h; };
  const opener = t.opener && on(t.opener), messages = t.messages.map(on);
  return opener !== t.opener || messages.some((m, i) => m !== t.messages[i]) ? { ...t, ...(opener ? { opener } : {}), messages } : t;
};

/** The post that brought the item of `t` to a thread: the letter's own first post, or the one a Board choice's thread opened with. */
const bringsItem = (t: OrgThread, kind: HeldKind, post: { from?: string; ref?: string } | undefined): boolean =>
  (kind === 'letter' ? post?.from === 'letter' && !!post.ref && post.ref === t.letter?.id : !!post && post === t.opener && post.ref === BOARD_CHOICE_REF);

/** The message that asks the letter or Board choice of `t`: the one with the item's choices, else the one still open under the item's own post, else the one the thread waits on for it. */
export function itemQuestion(t: OrgThread, kind: HeldKind): ThreadReply | undefined {
  const open = (rs: readonly ThreadReply[] | undefined) => (rs ?? []).filter((r) => r.kind === 'ask' && !r.options?.length);
  const posts = [t.opener, ...t.messages], asks = posts.flatMap((h) => open(h?.replies));
  const its = JSON.stringify(choicesIn(markOf(t, kind) as Parameters<typeof choicesIn>[0]));
  const same = asks.filter((r) => JSON.stringify(r.choices) === its);
  // Asked again with other words, it is on two messages: the one that waits, or that he answered, is the question.
  return same.find((r) => askStands(r, t)) ?? same.find(answeredByHim) ?? same[0]
    ?? posts.filter((h) => bringsItem(t, kind, h as { from?: string; ref?: string } | undefined)).flatMap((h) => open(h?.replies)).filter((r) => askStands(r, t)).pop()
    ?? (holdsHeld(t, kind) ? asks.filter((r) => askStands(r, t)).pop() : undefined);
}

/** The box of a card that the question of its letter or Board choice stands in, as his words typed in that question's own field name it. Pure. */
export function itemBox(t: OrgThread, kind: HeldKind): { re: string; replies: string[] } | undefined {
  const q = itemQuestion(t, kind), on = q && [t.opener, ...t.messages].find((h) => h?.replies?.includes(q));
  return on ? { re: on === t.opener ? 'opener' : (on as ThreadMessage).id, replies: [q.name] } : undefined;
}

/** The live letter or Board choice of `t` that its question `r` asks, whatever state the thread stands in; undefined: `r` is a question of the thread's own. Pure. */
export const itemAsked = (t: OrgThread, r: ThreadReply): HeldKind | undefined => (['letter', 'choice'] as const).find((kind) => liveHeld(t, kind) && itemQuestion(t, kind) === r);

/** How a letter or Board choice ended, as far as its question keeps it: his pick, and what a Board asks there now (`asks`; with no title of its own, its options too, `offers`). A letter has neither. */
export interface ItemEnd { kind: string; pick?: Picked; /** He acknowledged it and picked nothing. */ ack?: true; asks?: string; offers?: ReadonlyArray<{ value: string; label: string }> }
type Question = Pick<ThreadReply, 'ask' | 'text' | 'choices' | 'options'>;

const plain = (words: string): string => words.replace(/\s+/g, ' ').trim();

const pairs = (options: ReadonlyArray<{ id?: string; label: string }>): string => JSON.stringify(options.map((o) => [o.id, o.label]).sort());

/** The Board asks `q` still, by its title, or with none by the very same options: its page may ask something else under the same id later, with the same Yes and No. */
const asksStill = (q: Question, { asks, offers }: Pick<ItemEnd, 'asks' | 'offers'>): boolean => !!asks && [q.ask, q.text].some((w) => typeof w === 'string' && plain(w) === plain(asks))
  && (!offers || pairs(offers.map((o) => ({ id: o.value, label: o.label }))) === pairs(choicesOf(q)));

/** `said`, words written as a Board choice ended (choice-thread-model.ts choiceOutcome), name the option `label`, alone or with his own words after it. */
const saysPick = (said: string | undefined, label: string): boolean => said === `You answered: ${label}` || !!said?.startsWith(`You answered: ${label} \u201c`);

/**
 * His pick on the item of `kind`, when it surely answers its question `q`; THE one rule, live and in the repair. The Board
 * asks it still (asksStill): any option there, under its title also one reworded or added since. Else the thread's own last words
 * about it (`said`) must name the pick, and `q` must have been asked with it. A letter never asks something else: one it was
 * asked with. An answer kept with no label says the option's id.
 */
export function pickOn(q: Question, kind: HeldKind, end: Omit<ItemEnd, 'kind'>, said?: string): Picked | undefined {
  const { pick } = end, choices = choicesOf(q);
  if (!pick || asksStill(q, end)) return pick;
  const offered = !choices.length || choices.some((c) => c.label === pick.label || (pick.id === pick.label && c.id === pick.id));
  return offered && (kind === 'letter' || saysPick(said, pick.label)) ? pick : undefined;
}

/** `t` with the question of its letter or Board choice settled as the item ended (`end`), and the post it came with read when he answered it himself. `said`: the words its thread ends with. */
export function itemPicked(was: OrgThread, kind: HeldKind, end: ItemEnd, at: string, said?: string): OrgThread {
  const q = itemQuestion(was, kind), post = end.kind === 'his' && bringsItem(was, kind, was.opener) ? was.opener : undefined;
  const t = post ? { ...was, entriesRead: { ...was.entriesRead, opener: post.at } } : was;
  return q ? withReplies(t, (r) => (r !== q ? r : end.kind === 'his' && end.ack ? ackedOn(r, at) : choseOn(r, at, pickOn(r, kind, { ...end, pick: pickIn(end) }, said), end.kind === 'his'))) : t;
}

/** The letter or Board choice of `t` ended with no answer of his: its question, left open while the thread stood elsewhere, ends with it as `over` gives it. Pure. */
export function itemOver(t: OrgThread, kind: HeldKind, over: (r: ThreadReply) => ThreadReply): OrgThread {
  const q = itemQuestion(t, kind);
  return q?.undecided && askStands(q, t) ? withReplies(t, (r) => (r === q ? over(r) : r)) : t;
}

/**
 * The letter or Board choice of `t` ended with nobody's answer: what Walnut wrote of it, the post and question it came with and the line that says how it ended
 * (written at `at`), is told by that end. Any other message on the card stands as it did, unread too. Pure.
 */
export function itemTold(t: OrgThread, kind: HeldKind, at: string, why?: string): OrgThread {
  const q = itemQuestion(t, kind), post = bringsItem(t, kind, t.opener) ? t.opener : undefined, acted = { at, how: 'legacy' as const };
  const told = withReplies(t, (r) => (r.acted ? r : r === q ? { ...r, acted, ...(why ? { voidWhy: why } : {}) } : r.from === 'opener' && post?.replies?.includes(r) ? { ...r, acted } : r));
  return { ...told, entriesRead: { ...t.entriesRead, ...(post ? { opener: post.at } : {}), description: at } };
}

/** The option of his that an item's end names; none when he wrote back, or it was not he who answered. */
export const pickIn = (end: ItemEnd): Picked | undefined => (end.kind === 'his' ? end.pick : undefined);

/** The letter or Board choice of `t`, over already, was answered again (`end`), and what its question keeps of his pick is not so any more. One with no act on it (an older release ended it, or another task answered first) is left as it is: the two cannot be told apart here. */
export function itemPickMoved(t: OrgThread, kind: HeldKind, end: ItemEnd): boolean {
  if (end.kind !== 'his' && end.kind !== 'for_him') return false;
  const q = itemQuestion(t, kind), acted = q?.acted, kept = acted?.pick, now = pickIn(end);
  // Its last words are of the pick it holds: only the Board still asking it makes another answer there one on it.
  if (!q || (kind === 'choice' && !asksStill(q, end)) || (now && !pickOn(q, kind, end))) return false;
  return answeredByHim(q) && (kept && (kept.id ?? kept.label)) !== (now && (now.id ?? now.label));
}

/** `t` with each decision whose changed pick he took back before it went holding the pick before it again. */
export function pickBefore(t: OrgThread): OrgThread {
  return withReplies(t, (r) => {
    const { acted } = r;
    if (r.kind !== 'ask' || !acted || !answeredByHim(r)) return r;
    const gone = t.messages.find((m) => m.repick && m.delivery?.withdrawn && m.at === acted.at && (m.repick.askId ?? r.askId) === r.askId);
    const was = gone && pickOf(r, t as unknown as RepickThread);
    return was ? choseOn(r, was.by.at, labelled(r, was.label)) : r;
  });
}

/** A message of his as these read it. */
type HisWords = Pick<ThreadMessage, 'at' | 'text' | 're' | 'repick' | 'answers' | 'beside' | 'via' | 'delivery'>;
/**
 * The question of `t` that message `m` answered in that question's own field, as the question keeps it. A question a card keeps
 * open (undecided.ts) is answered by the box it stands in: the message names that box (`re`) and no decision id, so read alone
 * it is only words about a box, and a task that waits on one of several decisions of a card would never be told of the
 * answer. Undefined: `m` names no box, or it ended none. Pure.
 */
export function answeredInBox(t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords): ThreadReply | undefined {
  return m.re && !m.repick ? answeredAll(t, m)[0] : undefined;
}
/** Every question of `t` his message `m` answered: words in a box end each that waits in its Request (request-replied.ts). Pure. */
export function answeredAll(t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords): ThreadReply[] {
  if (!hisOwnMessage(m) || !mayAnswer(m)) return [];
  return [t.opener, ...t.messages].flatMap((h) => (h ? validReplies((h as { replies?: unknown }).replies) : [])).filter((r) => r.kind === 'ask' && answeredByHim(r) && r.acted!.at === m.at && !r.acted!.there);
}
/** `m` may be his answer to a decision of the card `t`, from whichever field of it: THE reading for one who has the card. Pure. */
export const repliesToDecision = (t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords): boolean => decisionReply(m) || (!!m.text?.trim() && !!answeredInBox(t, m));
/** The decision his message `m` on the card `t` names: by itself, or by the question that keeps it as its answer. Pure. */
export const decisionNamedOn = (t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords): string | undefined => decisionNamedIn(m) ?? answeredInBox(t, m)?.askId;
/** The question `id` of the card `t`, once his message `m` answered it. Pure. */
export const answeredBy = (t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords, id: string): ThreadReply | undefined => answeredAll(t, m).find((r) => r.askId?.toLowerCase() === id.toLowerCase());
/** Whether his message `m` answered the decision `id` of the card `t`, alone or with others of its Request. Pure. */
export const answersDecision = (t: Pick<OrgThread, 'opener' | 'messages'>, m: HisWords, id: string): boolean => decisionNamedOn(t, m)?.toLowerCase() === id.toLowerCase() || !!answeredBy(t, m, id);
