/**
 * The Time view of a Threads list (experiment threads_time_view): a feed ordered only by time, by
 * thread or by conversation. No groups, newest first, in one of two ways:
 *
 *   thread        one card per thread, in the order of its newest words (wordsAt)
 *   conversation  one item per conversation: a Request with every message in it (each message is in one
 *                 Request and shows once), or words an agent wrote on its own. A
 *                 thread shows as often as it has conversations, each at the time of its newest words
 *
 * A conversation is the boxes of one Request of the thread's card (thread-card-boxes.ts boxesOfCard,
 * request-runs.ts cardHeads), never a second reading of the messages: the two ways and the List can
 * not say different things. Pure.
 */
import { cardView, changedForHimAt, snoozedNow } from '@open-walnut/thread-view';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { questionAt } from '../../../../src/core/org/choice-reads';
import { asksByStatus, cardBoxStatus, conversationsOf } from './conversation-status';
import { lessEmptyPost, withMoreAnswers, withPost } from './request-more-answers';
import { waitsIn } from './waits-on';
import { withLastWordOnce, withOlderWords } from './request-older-words';
import { withAnswersInPlace } from './decision-answer';
import { questionNamer, withAnsweredAtHome, withDecidedQuestions, withQuestionAtHome } from './request-decided';
import { withUnreadInView } from './request-unread-in-view';
import { withHomes } from './request-home';
import { withUnnamed } from './request-unnamed';
import { readsWait } from './drawn-keys';
import { oneAnswerOnce, waitingAsServed } from './request-one-answer';
import { withHisWords } from './request-reactions';
import { everyBoxAck } from './thread-card-ack';
import { asStored } from './request-stored-words';
import { asksOf, piecesOf } from './request-pieces';
import { headOfBox, ownPart, cardHeads, runOfBox, storedAlone, withOwnAnswers, withStoredReplies, withUpdatesUnder, type RequestHead } from './request-runs';
import { boxesAsking } from './kept-question';
import { flat, readsWithOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import { isLocalWords } from './thread-drawn-now';
import { asksAlone, homeOf, saidBefore } from './light-request';
import { filedAs, type SentInPlace } from './sent-in-place';
import { saidByAnswer } from './picked-since';

export type TimeWay = 'thread' | 'conversation';
export const isTimeWay = (v: unknown): v is TimeWay => v === 'thread' || v === 'conversation';

/** One conversation of a thread, or (`whole`) a thread of a task below, drawn as its one card. */
export interface Conversation {
  /** Stable while its thread keeps it: the thread, the task whose record it is, and the box. */
  id: string;
  t: OrgThread;
  b: CardBox<OrgThreadMessage> | null;
  /** Every box of its Request, in the order he asked, where it has more than `b`: the one that asks him, else the newest. */
  run?: ReadonlyArray<CardBox<OrgThreadMessage>>;
  /** What its Request is called; none: it is in none that has a title. */
  title?: string;
  /** When its newest words came. */
  at: string;
  /** When the node's newest words on it came; none on words of his with no answer yet. What is new to him goes by it, never by his own words. */
  said: string;
  /** Nothing on it for him: one grey line until he opens it. */
  read: boolean;
  /** His words with no answer yet, "on it" said under them or not: nothing to read, so no dot. */
  his: boolean;
  /** Nothing in it waits for him, though he is not through with it: a question he put aside, words he has not read on a thread that is closed (Done, as in the List). */
  rests?: true;
  /** An answer in it is put aside, and nothing else in it is his: he is not through with it, though it is a line. */
  aside?: true;
  /** The decision in it is one he answered here (withAnswered), whatever else of its Request stands beside it. */
  past?: true;
  /** One he answered here (withAnswered): what its thread held as he did. */
  had?: ReadonlySet<string>;
}

/** Every box an item draws. */
export const boxesIn = (c: Pick<Conversation, 'b' | 'run'>): ReadonlyArray<CardBox<OrgThreadMessage>> => c.run ?? (c.b ? [c.b] : []);
/** `c` with each of its boxes as `make` gives it, less those it gives none for; null with none left. `c` itself where nothing changes. */
export function withBoxes(c: Conversation, make: (b: CardBox<OrgThreadMessage>) => CardBox<OrgThreadMessage> | null): Conversation | null {
  const was = boxesIn(c), made = was.map(make), run = made.filter((b) => b !== null);
  if (made.every((b, i) => b === was[i])) return c;
  if (!run.length) return null;
  const { run: _run, ...rest } = c;
  return { ...rest, b: made[was.indexOf(c.b!)] ?? run[run.length - 1]!, ...(run.length > 1 ? { run } : {}) };
}

/** The Request `c` is, as the card numbers it: by the first of its boxes that is in one, a decision by the message it was asked under. None: words of the agent's own, or of his that ask nothing. */
export function requestOf(c: Pick<Conversation, 't' | 'b' | 'run'>, heads: ReadonlyMap<string, RequestHead> = cardHeads(c.t)): RequestHead | undefined {
  for (const b of boxesIn(c)) { const h = heads.get(runOfBox(heads, b, homeOf(heads, c.t, b))); if (h?.n) return h; }
  return undefined;
}

/**
 * Which line at the end of the lighter list `c`, with nothing for him, goes under. What still waits in it (words of his with no answer
 * yet, what is put aside) and the card of a task below stand where the List has their thread (`group`: threadGroupOf), or, where that
 * is another, by what waits in it; the rest is done. Pure.
 */
export function restOf(c: Conversation, group: ThreadGroup): 'wip' | 'wait' | 'done' {
  const aside = !!c.rests || !!c.aside;
  if (c.t.closed || (c.b && !c.his && !aside)) return 'done';
  return group === 'waiting' ? 'wait' : group === 'working' ? 'wip' : !c.b ? 'done' : aside ? 'wait' : 'wip';
}

const latest = (...at: Array<string | undefined>): string => at.reduce<string>((a, b) => (b && b > a ? b : a), '');
const byNewest = (a: { at: string; id: string }, b: { at: string; id: string }): number => b.at.localeCompare(a.at) || a.id.localeCompare(b.id);

/** The threads the Time view shows: every one but those put aside and the lines of merged ones. `aside`: those put aside too, for a list with a line of their own (2026-12-28: By conversation showed them nowhere). */
export const inTime = (threads: readonly OrgThread[], now: number, aside = false): OrgThread[] =>
  threads.filter((t) => (aside || !snoozedNow(t, now)) && !(t.closed && (t.mergedInto || t.movedTo)));

/**
 * When the newest words on a thread came, his or the node's: what By thread goes by and every row there says. A
 * close says nothing new (2026-12-24: a thread Walnut closed ten minutes after his Acknowledge stood on top as
 * "just now", its words three hours old), so its time is left out.
 */
export const wordsAt = (t: OrgThread): string => changedForHimAt({ ...t, closed: undefined });

/** When the node's newest words on a thread came: its summary, its decision, its first post, an answer. '' for none. */
export const newsAt = (t: OrgThread): string => latest(t.replyAt, questionAt(t), t.opener?.by === 'human' ? undefined : t.opener?.at, ...t.messages.map((m) => m.answer?.at));

/** By thread: newest words first, whatever its state; what is put aside goes under the line at the end (time-for-him.ts). */
export const threadsByTime = (threads: readonly OrgThread[], now: number): OrgThread[] => {
  const at = new Map(threads.map((t) => [t, wordsAt(t)] as const));
  return inTime(threads, now, true).sort((a, b) => at.get(b)!.localeCompare(at.get(a)!));
};

/** What the page knows of a card that this model does not: its decision (ThreadDecisionOnly.tsx decisionOf, decidesAs), and whether every unread box has its Acknowledge. */
export interface CardFacts { decision: (t: OrgThread) => { stored: OrgThread; decides: boolean | 'after' }; everyAck: boolean; /** threads_conversation_status: each says its status at its foot. */ status?: boolean; /** threads_request_response: one answer to several of his messages is one conversation. */ once?: boolean; /** threads_light_card: what is put aside has a line of its own here. */ aside?: boolean }

/** Boxes of the node's own words: one with no Acknowledge, where every unread one has its own, has nothing for him (a question he answered in his own words). */
const NODE_WORDS: ReadonlySet<string> = new Set(['update', 'opener']);

/** A thread's conversations, in no order. */
export function itemsOfThread(t: OrgThread, shared: ReadonlySet<string>, now: number, facts: CardFacts): Conversation[] {
  const key = `${t.owner?.task_id ?? ''}/${t.id}`;
  // A thread of a task below is here for what it asks him: its card is one thing, as in the List.
  if (t.owner) return [{ id: `${key}/card`, t, b: null, at: wordsAt(t), said: newsAt(t), read: false, his: false }];
  const { stored, decides } = facts.decision(t);
  const made = boxesAsking(stored, cardView(stored, shared, { reply: true }), shared, decides, now);
  const card = facts.everyAck ? everyBoxAck(made) : made;
  // Words that answer none of his messages are in the item of the Request that holds them (request-home.ts), and the answer of none (request-unnamed.ts).
  const heads = facts.once ? cardHeads(t) : null, { boxes: stands, kept, whole } = facts.once ? asStored(card, t) : { boxes: card, kept: t, whole: t }, own = facts.once ? withAnsweredAtHome(stands, t) : stands;
  const homed = (b: CardBox<OrgThreadMessage>): string | undefined => homeOf(heads, t, b);
  const each = withStoredReplies(withUpdatesUnder(heads ? withOwnAnswers(own, kept, undefined, heads) : own, kept, { requests: facts.once, news: facts.once }), kept, storedAlone(!!card.decision, facts.once));
  // What asks him goes by his acts on each reply, as on the card (request-unread-in-view.ts).
  // His short word on an answer stands in the item of what it is about, as in the List (request-reactions.ts), never as an item of its own.
  // The decision's item says its own words alone: what was said on the way to it is an item of its own while he has it to read.
  const alone = <B extends CardBoxes<OrgThreadMessage>>(b: B): B => (b.decision?.more ? { ...b, decision: { ...b.decision, more: undefined } } : b);
  const boxes = facts.once ? lessEmptyPost(withHomes(withAnswersInPlace(withOlderWords(withLastWordOnce(waitingAsServed(withHisWords(withUnreadInView(withUnnamed(alone(withQuestionAtHome(withDecidedQuestions(decisionApart(oneAnswerOnce(withMoreAnswers(withPost(each, kept), kept), t), homed), t), t)), whole, questionNamer(t)), t, conversationsOf(t))), t), t), t), heads), t, heads)) : each;
  const conv = facts.status ? conversationsOf(t) : null, unanswered = waitsIn(t);
  // A decision's item asks him, whatever stands beside it.
  const owed = (b: CardBox<OrgThreadMessage>): boolean => !!facts.once && b.kind !== 'decision' && unanswered(b);
  const of = (b: CardBox<OrgThreadMessage>, earlier: boolean): Conversation => {
    // The earlier note its newest words carry is read with them (one Acknowledge for both): the card's update, before it is drawn in a question's item.
    const keyed = b.ack ?? (b.readBy ? null : readsWithOf(card, b)) ?? null, ack = keyed && readsWait(t, b) === false ? null : keyed;
    const box = ack === b.ack ? b : { ...b, ack };
    // Each message in it asks by itself, as in the List (request-pieces.ts): the box has one word, and that of a question nobody answered, or of one he put off, stood over words he had not read.
    const says = asksByStatus(conv, box), asks = !!facts.once && b.kind !== 'decision' && piecesOf(t, box).some((x) => asksOf(x, null)), by = b.kind === 'decision' ? null : asks ? 'asks' : says;
    // An unanswered message from the user is never read: folded as read, it would not show that it still waits. This holds whatever read words stand beside it: the list the card's own Requests ask. Nor is an answer to a decision.
    const read = by === 'asks' || owed(b) ? false : by === 'through' || (earlier ? !b.unread : facts.everyAck && NODE_WORDS.has(b.kind) && !ack && !b.live && !b.seen);
    // The answers that came after the first are its words too: a new one is as new here as one of its own.
    const news = latest(b.at, ...(b.more ?? []).map((r) => r.at)), title = headOfBox(heads, b)?.title;
    return {
      id: `${key}/${(b as Apart).item ?? b.key}`, t, b: box, ...(title ? { title } : {}),
      at: latest(news, b.asked, b.messages[b.messages.length - 1]?.at) || b.before || t.createdAt,
      said: b.kind !== 'waiting' ? news : by === 'asks' ? latest(...(b.more ?? []).map((r) => r.at)) : '',
      read,
      // One the store moved the answer of to another message of his may still hold a message he has to read.
      // One answered by a message in another Request waits for nothing, though no words stand under it here.
      his: by !== 'asks' && ((b.kind === 'waiting' && b.waits !== false) || owed(b) || (by === 'works' && !read)),
      ...(!read && (t.closed || (b.kind === 'decision' && says === 'through' && !readsWait(t, b))) ? { rests: true as const } : {}),
      ...(facts.aside && conv?.of && cardBoxStatus(conv, { decision: null, open: [box] }, box, { earlier: false, below: true })?.status === 'wait' ? { aside: true as const } : {}),
    };
  };
  return byRequest([...(boxes.decision ? [of(boxes.decision, false)] : []), ...boxes.open.map((b) => of(b, false)), ...boxes.earlier.map((b) => of(b, true))], (b) => (b.kind === 'decision' ? homed(b) : runOfBox(heads, b)));
}

const askedAt = (c: Conversation): string => c.b!.asked ?? c.b!.messages[0]?.at ?? c.at;

/**
 * The items of one Request as one, by the name of the first of them, so a Reply in it, and each answer after, joins the
 * item it was written in. Without this the same message shows both in that card and as a new "No reply yet" item, and it is
 * unclear which one to continue. The item is unread while any part of it is; it waits while its last words are the user's.
 * A decision stays an item of its own, but for one with a Request to stand in, which is then what the item asks. Pure.
 */
function byRequest(items: readonly Conversation[], request: (b: CardBox<OrgThreadMessage>) => string | undefined): Conversation[] {
  const runs = new Map<string, Conversation[]>();
  for (const c of items) { const id = request(c.b!); if (id) runs.set(id, [...(runs.get(id) ?? []), c]); }
  const joined = new Map<Conversation, Conversation | null>();
  for (const run of runs.values()) {
    if (run.length < 2) continue;
    // His words head it: a decision in it is under them, whatever time it has.
    const isAsk = (c: Conversation): number => (c.b!.kind === 'decision' ? 1 : 0);
    run.sort((x, y) => isAsk(x) - isAsk(y) || askedAt(x).localeCompare(askedAt(y)));
    const first = run.find((c) => !c.b!.card) ?? run[0]!, asks = run.filter((c) => !c.read && !c.his && !c.rests), last = run.find((c) => c.b!.kind === 'decision') ?? asks[asks.length - 1] ?? run[run.length - 1]!;
    for (const c of run) joined.set(c, null);
    // One he is done with waits for nothing beside one that does.
    const drawn = run.map((c) => (c.read && c.b!.waits !== false ? { ...c.b!, waits: false as const } : c.b!));
    joined.set(first, {
      id: first.id, t: first.t, b: drawn[run.indexOf(last)]!, run: drawn, ...(first.title ? { title: first.title } : {}),
      at: latest(...run.map((c) => c.at)), said: latest(...run.map((c) => c.said)),
      read: run.every((c) => c.read), his: !asks.length && run.some((c) => c.his && !c.read), ...(!asks.length && run.some((c) => c.rests) ? { rests: true as const } : {}), ...(!asks.length && run.some((c) => c.aside) ? { aside: true as const } : {}),
    });
  }
  return items.flatMap((c) => { const j = joined.get(c); return j === undefined ? [c] : j ? [j] : []; });
}

/** The end of the name of his words' item beside a decision that has their own. The box in it keeps its key: a Reply begun in it is kept by that, for the List and the next visit. */
const SAID = '/said';
type Apart = CardBox<OrgThreadMessage> & { /** Its item's name, where another item has its key. */ item?: string };

/**
 * `boxes` with what the decision's box holds in a box each: his words with the answers they had, and the question it asks him now, which
 * is no answer to them (with the answers left out, a request would seem to be met with an unrelated question).
 * Whichever of the two came first keeps the key, so the item he has in front of him stays that one and the other comes in above. An answer
 * he has not read gets its Acknowledge as any box does (request-unread-in-view.ts), on his words. Pure.
 */
function decisionApart(boxes: CardBoxes<OrgThreadMessage>, home?: (b: CardBox<OrgThreadMessage>) => string | undefined): CardBoxes<OrgThreadMessage> {
  const asked = boxes.decision && home?.(boxes.decision) ? boxes.decision : null, his = asked && saidBefore(asked);
  // In its Request's item: his words by their own name, so the item is the same one before he answers and after.
  if (asked) return { ...boxes, decision: asksAlone(asked), earlier: his ? [...boxes.earlier, his] : boxes.earlier };
  const d = boxes.decision, last = d?.more?.[d.more.length - 1];
  if (!d || !last || !d.messages.length) return boxes;
  const { more, ...asks } = d, rest = more!.slice(0, -1), before = more![0]!.at < d.at;
  const said: Apart = { key: d.key, ...(before ? {} : { item: `${d.key}${SAID}` }), ackId: d.ackId, kind: 'answer', messages: d.messages, asked: d.asked ?? d.messages[0]!.at, at: last.at, text: last.text, ack: null, waits: false, ...(rest.length ? { more: rest } : {}) };
  return { ...boxes, decision: { ...asks, ...(before ? { key: 'decision', ackId: 'description' } : {}), messages: [] }, earlier: [...boxes.earlier, said] };
}

/** Nothing on it but words of his. */
const onlyHis = (c: Conversation): boolean => !!c.b && boxesIn(c).every(hisAlone);
/** When the last words of his on it were said. */
const lastSaid = (c: Conversation): string => latest(...boxesIn(c).flatMap((b) => b.messages.map((m) => m.at)));
const hisAlone = (b: CardBox<OrgThreadMessage>): boolean => b.kind === 'waiting' && !!b.messages.length && !b.text?.trim() && !b.live && !b.handedTo?.length;

/**
 * What he said that waits for no reply (the option he picked), and the news that came next on its thread with no words of
 * his: one item, his words over the news, as a question with its answer is. `drawn`: his words have an item in front of
 * him already: it stays, for one that goes moves what is under it. `list`: newest first. Pure.
 */
export function withPicks(list: readonly Conversation[], drawn: (id: string) => boolean): readonly Conversation[] {
  const before = new Map<OrgThread, Conversation>();
  const under = new Map<Conversation, Conversation>(), taken = new Set<Conversation>();
  for (const c of [...list].reverse()) {
    if (!c.b) continue;
    const said = before.get(c.t);
    before.set(c.t, c);
    if (c.b.kind !== 'update' || c.b.card || c.b.messages.length || !said || said.run || !onlyHis(said) || !said.read || drawn(said.id)) continue;
    under.set(c, { ...c, b: { ...c.b, kind: 'answer', messages: said.b!.messages, ...(said.b!.asked ? { asked: said.b!.asked } : {}) } });
    taken.add(said);
  }
  return under.size ? list.filter((c) => !taken.has(c)).map((c) => under.get(c) ?? c) : list;
}

/** Every conversation, newest first. `made`: each thread's, kept while the thread is the same object. */
export function byConversation(threads: readonly OrgThread[], shared: ReadonlySet<string>, now: number, facts: CardFacts, made?: WeakMap<OrgThread, Conversation[]>): Conversation[] {
  return inTime(threads, now, facts.aside).flatMap((t) => {
    const had = made?.get(t);
    if (had) return had;
    const list = itemsOfThread(t, shared, now, facts);
    made?.set(t, list);
    return list;
  }).sort(byNewest);
}

/**
 * `c`, an item of his words, without the questions of the decisions kept on its thread (`asked`): each is said on its
 * decision while that stays. Null when nothing else is on it. A reply is the question when it is kept as that decision or
 * says the very words the decision has: an answer that only names it stays, for he may not have read it. Pure.
 */
function withoutAsked(c: Conversation, asked: readonly Conversation[]): Conversation | null {
  const isIt = (r: { text?: string; decided?: string }) => asked.some((a) => {
    const ask = a.t.ask?.trim(), words = flat(ownPart(r.text ?? ''));
    return (!!ask && r.decided === ask) || (!!words && (words === flat(ownPart(a.b!.text ?? '')) || words === flat(ask ?? '')));
  });
  return withBoxes(c, (b) => {
    const more = b.more?.filter((r) => !isIt(r));
    if (b.kind !== 'answer' || (!isIt(b) && more?.length === b.more?.length)) return b;
    if (!isIt(b)) return { ...b, more };
    const last = more?.[more.length - 1];
    if (!last) return null;
    const { decided: _d, chose: _c, more: _m, ...own } = b;
    return { ...own, ...last, ...(more!.length > 1 ? { more: more!.slice(0, -1) } : {}) };
  });
}

/**
 * `list` with the decisions he answered from it still items of it, each done with, while the list holds his press on its
 * thread (`holds`): a thread that asks nothing now has no such conversation, and its item went from under his eyes with
 * everything under it coming up. `was`: those kept so far, by item; `answered`: he answered this one. An item of his words
 * whose name such a decision has (it was asked under them) stands beside it by the name it has beside an open one, never
 * left out: an answer he had not read went with it (2026-12-25). `beside`: the ones so named, for the rest of the visit, so
 * none moves as the decision goes. Pure but for the two.
 */
export function withAnswered(list: readonly Conversation[], was: Map<string, Conversation>, threads: readonly OrgThread[], answered: (c: Conversation) => boolean, holds: (id: string) => boolean, beside: Set<string> = new Set()): Conversation[] {
  for (const c of list) if (c.b?.kind === 'decision' && answered(c)) was.set(c.id, { ...c, had: hadOf(was.get(c.id), c.t) ?? new Set(c.t.messages.filter((m) => !isLocalWords(m)).map((m) => m.id)) });
  const here = new Map(list.map((c) => [c.id, c]));
  const kept = new Map<string, Conversation>();
  for (const [id, c] of was) {
    const t = holds(c.t.id) ? threads.find((x) => x.id === c.t.id && x.owner?.task_id === c.t.owner?.task_id) : undefined;
    if (!t) was.delete(id);
    else if (here.get(id)?.b?.kind !== 'decision') kept.set(id, { ...c, t, read: true });
  }
  if (!was.size && !beside.size) return [...list];
  // One he answered whose item asks the next question by now too: its picture stands over that.
  const on = (t: OrgThread) => [...was.values()].filter((c) => c.t.id === t.id && c.t.owner?.task_id === t.owner?.task_id);
  const live = list.flatMap((c) => {
    if (!c.b || c.b.kind === 'decision') return [c];
    // The question stands in the item of its Request, answered, beside whatever the thread says of that Request now.
    const inIt = kept.has(c.id) && was.get(c.id)!.run ? was.get(c.id)! : null;
    if (inIt) { kept.delete(c.id); return [{ ...c, b: inIt.b, run: [...boxesIn(c), inIt.b!], had: inIt.had!, past: true as const }]; }
    const asked = on(c.t), said = asked.length && c.b.messages.length ? withoutAsked(c, asked) : c;
    if (!said) return [];
    if (kept.has(c.id)) {
      const d = was.get(c.id)!;
      beside.add(c.id);
      // Nothing under them: those the decision has, and his answer to it, stand there already; what he wrote since stands here.
      if (boxesIn(said).every((b) => !b.text?.trim() && !b.live)) {
        const his = saidByAnswer(d.t, d.had!, c.t);
        const left = withBoxes(said, (b) => { const messages = b.messages.filter((m) => m.id !== his && !d.b!.messages.some((x) => x.id === m.id)); return messages.length ? { ...b, messages } : null; });
        if (!left) { beside.delete(c.id); return []; }
        return [{ ...left, id: `${c.id}${SAID}`, at: lastSaid(left) }];
      }
    }
    return [beside.has(c.id) ? { ...said, id: `${c.id}${SAID}` } : said];
  });
  return [...live, ...kept.values()].sort(byNewest);
}

export interface Placed {
  order: string[];
  /** How many came in since the order was last made by time: drawn on top of the ones he had. */
  added: number;
}

/** What the thread held as he answered the question it asks now; none when `was` is another question. */
const hadOf = (was: Conversation | undefined, t: OrgThread): ReadonlySet<string> | undefined => (was && was.t.needsAt === t.needsAt && was.t.ask === t.ask ? was.had : undefined);

/** What he sent from an item of `thread`, standing in it where he wrote it. */
export interface Stood { thread: string; s: SentInPlace }

/**
 * `list` without his words that stand where he wrote them and have no more on them: said there, once. The moment more
 * comes (the reply, "on it") they are an item with it, on top as every new one. `answered`: the decisions he answered
 * here (withAnswered `was`), each of which says his answer. Pure.
 */
export function withoutStanding(list: readonly Conversation[], stood: readonly Stood[], answered: ReadonlyMap<string, Conversation>): readonly Conversation[] {
  const kept = [...answered.values()];
  if (!stood.length && !kept.length) return list;
  const answer = (t: OrgThread, m: OrgThreadMessage) => kept.some((k) => k.t.id === t.id && saidByAnswer(k.t, k.had!, t) === m.id);
  const stands = (t: OrgThread, m: OrgThreadMessage) => answer(t, m) || stood.some((x) => x.thread === t.id && !x.s.pictures && filedAs(x.s, m));
  return list.flatMap((c) => {
    if (!c.b) return [c];
    // Words in a row wait in one box: the last of them go from it, the box with them once none is left, and an item of nothing else with that.
    const left = withBoxes(c, (b) => {
      if (!hisAlone(b)) return b;
      const { messages } = b;
      let n = messages.length;
      while (n && stands(c.t, messages[n - 1]!)) n--;
      return n === messages.length ? b : n ? { ...b, messages: messages.slice(0, n) } : null;
    });
    return left === c ? [c] : left ? [onlyHis(left) ? { ...left, at: lastSaid(left) } : left] : [];
  });
}

/**
 * Where each conversation is drawn. With no order yet (the view opens, the user presses the red dot):
 * by time. After that no listed conversation moves among the others, at any scroll position, so the
 * page being read stays fixed: a new one goes in by its time, so on top, and the list's keeper holds
 * what the user looks at (useThreadsHold.ts `never`). One whose reply came stays where it is.
 */
export function placed(was: Placed | null, list: readonly Conversation[]): Placed {
  if (!was) return { order: list.map((c) => c.id), added: 0 };
  const known = new Set(was.order);
  const here = new Map(list.map((c) => [c.id, c]));
  const next = was.order.filter((id) => here.has(id));
  const at = new Set(next);
  // Oldest first, each before the first one older than it.
  for (const c of [...list].reverse()) {
    if (at.has(c.id)) continue;
    const i = next.findIndex((id) => here.get(id)!.at < c.at);
    next.splice(i < 0 ? next.length : i, 0, c.id);
  }
  return { order: next, added: was.added + next.filter((id) => !known.has(id)).length };
}
