/**
 * Every answer the thread keeps under a message of the user stands on its card (experiment threads_request_response), so
 * no words written to the user are lost from view. A message has one place for its first answer, and that is what its box
 * draws; what else the node answered it is stored beside it, under the same message, and the box alone does not draw it.
 * Each such answer is put on the message's box with its own time (`more`), in the order they were said; words another box
 * draws and words an answer there already holds are not said again; a later copy that holds an earlier one whole stands for both.
 *
 * Every word written to the user is here, whatever the agent called it: what it is called decides the card's status and
 * whether it asks for an Acknowledge, never whether it is shown. Leaving out what is marked "on it" or "update" would take
 * a full answer off the page once the next one comes, and leave a request with no response. What tells an answer from news
 * is where its words came from, never its label: a turn's own reply to the user (`from: answer`) always stands. News on the
 * way (a line the node wrote on the card while at work, an answer it said was wrong) stands too; once acknowledged, it is
 * a note (`note`), and a long run of those takes one row (request-updates.tsx).
 * For the drawing alone: nothing is marked read and no Acknowledge changes. Pure.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { holdsWords, sameEnd, twoTurns } from '../../../../src/core/org/one-reply';
import { putQuestion, questionNameOf, sameQuestion, wordingsOn } from '../../../../src/core/org/ask-earlier';
import { earlierHeadFor, notesIn, splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { hisOwnAct, isAnswerToHim, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { replyOfSummary } from '../../../../src/core/org/thread-one-wording';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { asksNow } from './decision-ended';
import { ownPart, storedOwn } from './request-runs';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;

/** `whole` says `words`: the same, or a run of its paragraphs, or long ones inside it (a note keeps no empty lines). */
export const within = (whole: string, words: string): boolean => saysNote(whole, words) || holdsWords(whole, words, words.trimEnd().endsWith('\u2026'));

/** `r` and `x` put two questions, by their ids: not one put otherwise `beside` it, nor one put again under another message. */
export const otherQuestion = (r: ThreadReply, x: ThreadReply, beside: readonly ThreadReply[]): boolean => r !== x && putQuestion(r) && putQuestion(x) && !sameQuestion(r, [...beside, x], putQuestion).includes(x);
/**
 * The question the words `x` of box `b` put. One beside the box's own words has its name (`askOf`, put below). The box's own words come from
 * the card with their time and no id, so they are the question kept under its messages at that moment; of the same words at no such moment, the
 * last. Two questions with one explanation are two: which of them it is, is never told by the words. Pure.
 */
export function questionSaid(x: { text?: string | undefined; at: string; askOf?: string | undefined }, b: Pick<Box, 'messages'>, t: OrgThread): ThreadReply | undefined {
  const on = [...(t.opener ? [{ ...(t.opener as { replies?: ThreadReply[] }), id: 'opener' }] : []), ...(t.messages as readonly Msg[])], all = (ms: typeof on): ThreadReply[] => ms.flatMap((m) => (m.replies ?? []).filter(putQuestion));
  if (x.askOf !== undefined) return all(on).find((r) => questionNameOf(r) === x.askOf);
  const words = flat(ownPart(x.text ?? ''));
  if (!words) return undefined;
  const its = all(b.messages.length ? on.filter((m) => b.messages.some((y) => y.id === m.id)) : on).filter((r) => flat(ownPart(r.text) || r.ask?.trim() || '') === words);
  return its.filter((r) => r.at === x.at).pop() ?? its.filter((r) => sameEnd(r.at, x.at)).pop() ?? (b.messages.length ? its.pop() : undefined);
}

/** The box what the node said on a thread it opened stands on: its first post, else the first box of the card with words. Pure. */
export const openerBoxOf = (b: CardBoxes<OrgThreadMessage>): Box | undefined => {
  const all = [...(b.decision ? [b.decision] : []), ...b.earlier, ...b.open];
  return all.find((x) => x.key === 'opener') ?? b.earlier.find((x) => x.text?.trim()) ?? all.find((x) => x.kind !== 'waiting');
};

/** The first post keeps its own question alone, in the very words that ask it: once he answered, it is a box of its choices (request-decided.ts withFirstQuestion). */
const asksAlone = (kept: readonly ThreadReply[]): boolean => kept.length === 1 && kept[0]!.kind === 'ask' && flat(kept[0]!.text) === flat(kept[0]!.ask ?? '');
/** The box is of another message: it holds words of his, or an update stored under one. */
const anothers = (b: Box, t: OrgThread): boolean => b.messages.length > 0 || (b.kind === 'update' && (t.messages as readonly Msg[]).some((m) => m.replies?.some((r) => flat(r.text) === flat(b.text ?? ''))));
/** What the first post of `t` keeps under it, its own words aside. */
const keptOnPost = (t: OrgThread): ThreadReply[] => ((t.opener as { replies?: ThreadReply[] } | undefined)?.replies ?? []).filter((r) => !isOpenerCopy(r));
/** Its own words are his to read still: the box they are drawn in has their key (request-unread-in-view.ts). */
const postUnread = (t: OrgThread): boolean => !!(t.opener as { replies?: ThreadReply[] } | undefined)?.replies?.some((r) => isOpenerCopy(r) && !r.acted);
/** Those words are a message he has to read, by the server's word on it: those that put a decision wait with it, said there. With no word of the server on them: unread, and not `said` by the decision's box already. */
const postAsks = (t: OrgThread, said = ''): boolean => { const of = (t as { status5?: { messages?: Record<string, string> } }).status5?.messages?.[(t.opener as { id?: string } | undefined)?.id ?? '']; return of === undefined ? postUnread(t) && !within(said, t.opener!.text) : of === 'read'; };
/**
 * `boxes` with a box for the thread's first post where none is drawn, its words being the card's title, and what was said under it
 * would go on a box of another message: it is its Request's (a Board choice's end must not stand in the Request after it). The decision's box
 * is another message too: it is drawn with its question alone, so what it holds of the first post, unread updates among it, needs a box of its own. Pure.
 */
export function withPost<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const kept = keptOnPost(t), on = kept.length ? openerBoxOf(boxes) : undefined;
  if (!on || on.key === 'opener' || asksAlone(kept) || (on.kind !== 'decision' && (!anothers(on, t) || postUnread(t)))) return boxes;
  return { ...boxes, earlier: [{ key: 'opener', ackId: 'opener', kind: 'opener', messages: [], at: t.opener!.at, ack: null, waits: false, ...(postAsks(t, on.text) ? { text: t.opener!.text } : {}) }, ...boxes.earlier] };
}
/** `boxes` less such a box nothing was put on. */
export const lessEmptyPost = <B extends CardBoxes<OrgThreadMessage>>(boxes: B): B => {
  const empty = (b: Box): boolean => b.key === 'opener' && b.kind === 'opener' && !b.text?.trim() && !b.more?.length && !b.chose && !b.ack;
  return boxes.earlier.some(empty) ? { ...boxes, earlier: boxes.earlier.filter((b) => !empty(b)) } : boxes;
};

/**
 * An answer that was corrected, and then said again in the same words, is of the time it was said again: with its first time the
 * words it took back would stand after it, as if they were the newer ones ("hot", then "cold" and "hot" a turn later). Pure.
 */
function saidAgain(b: Box, byId: ReadonlyMap<string, Msg>): Box {
  if (b.live || !b.text?.trim()) return b;
  const words = flat(ownPart(b.text));
  for (const m of b.messages) {
    const kept = byId.get(m.id)?.replies ?? [], fixed = (r: ThreadReply): boolean => kept.some((x) => x.corrects && x.replaces === r.name);
    const same = kept.filter((r) => r.kind !== 'ask' && flat(ownPart(r.text)) === words), now = same.at(-1);
    if (now && !fixed(now) && now.at > b.at && same.some((r) => r.at < now.at && fixed(r))) return { ...b, at: now.at };
  }
  return b;
}

/**
 * Of one question the agent wrote again, only the newest wording stands: one that was only taken over by the next is drawn by no message of
 * the card (ask-earlier.ts wordingsOn; its line opens what he may have missed of it).
 */
export function withMoreAnswers(given: CardBoxes<OrgThreadMessage>, t: OrgThread, stored: ReturnType<typeof storedOwn> = storedOwn(!!given.decision)): CardBoxes<OrgThreadMessage> {
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const opener = t.opener as { replies?: ThreadReply[] } | undefined, summary = replyOfSummary(t);
  const [open, earlier] = [given.open, given.earlier].map((xs) => xs.map((b) => saidAgain(b, byId))) as [Box[], Box[]];
  const boxes = open.some((b, i) => b !== given.open[i]) || earlier.some((b, i) => b !== given.earlier[i]) ? { ...given, open, earlier } : given;
  const { over, his } = wordingsOn(t), gone = (r: ThreadReply | undefined): boolean => !!r && over.has(questionNameOf(r));
  // A box whose own words are such a wording says what else its message was told, or nothing.
  const old = new Set(over.size ? [...boxes.earlier, ...boxes.open].filter((b) => b.messages.length > 0 && !b.live && gone(questionSaid(b, b, t))) : []);
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.earlier, ...boxes.open];
  const drawn = all.filter((b) => !old.has(b)).flatMap((b) => (b.text?.trim() ? [b.text] : []));
  const said: Array<{ b: Box; text: string; words: string; at: string; asks: ThreadReply | undefined }> = [], byWords = new Map<string, typeof said>();
  const nowSaid = (b: Box, text: string, at: string, asks?: ThreadReply): void => { const d = { b, text, words: flat(ownPart(text)), at, asks }, had = byWords.get(d.words); said.push(d); if (had) had.push(d); else byWords.set(d.words, [d]); };
  for (const b of all) if (b.text?.trim() && !old.has(b)) nowSaid(b, b.text, b.at, questionSaid(b, b, t));
  // Two questions are two messages however alike their words: one is another's only as the same question put otherwise (`replaces`, `askId`),
  // and an older wording he answered or wrote on is its own message all the same.
  const beside = new Map([opener, ...t.messages].flatMap((m) => { const kept = (m as Msg | undefined)?.replies ?? []; return kept.map((r) => [r, kept] as const); }));
  const apart = (r: ThreadReply, asks: ThreadReply | undefined): boolean => !!asks && (otherQuestion(r, asks, beside.get(r) ?? []) || (r !== asks && putQuestion(r) && his.has(questionNameOf(r.at < asks.at ? r : asks))));
  // A reply stands under the message it is stored under, even when another Request has the same short words from an earlier
  // time, or words with these in them: else an unread reply is drawn in the wrong Request. So what another message was told
  // says it only as the same reply filed twice, or from the place an answer had before replies, at that moment.
  // The first post, the card's update and a question put to the user are messages of their own the same way: the same words of another moment
  // are not this reply, nor is an older note at the end of an update of that moment, nor a first post that says more: its key does not read this
  // (else an unread reply under a later message is drawn nowhere but in the first post).
  const another = (d: (typeof said)[number], b: Box, r: ThreadReply, k: string): boolean => d.b !== b
    && (!d.b.messages.length ? (!!d.at && !sameEnd(d.at, r.at) && !(d.b.kind === 'update' && r === summary && d.words === k)) || (d.b.kind === 'opener' && r.kind !== 'ask' && d.words !== k) || (d.b.kind === 'update' && !within(ownPart(d.text), ownPart(r.text) || r.ask?.trim() || '')) : !sameEnd(d.at, r.at) || d.b.messages.some((m) => byId.get(m.id)?.replies?.some((y) => flat(ownPart(y.text)) === d.words && (d.words !== k || twoTurns(y, r)))));
  const stands = (b: Box, r: ThreadReply, text: string): boolean => {
    const k = flat(text), here = (d: (typeof said)[number]): boolean => !apart(r, d.asks) && !another(d, b, r, k);
    // The very words first: the look inside longer ones is the slow part.
    // What was said to the same message before it is not it, though it says these words with more (an unread "Done." after "The beds are watered. Done." on the way).
    const before = (d: (typeof said)[number]): boolean => d.b === b && !!d.at && d.at < r.at && !sameEnd(d.at, r.at);
    return !!byWords.get(k)?.some(here) || said.some((d) => d.words !== k && here(d) && !before(d) && within(d.text, text));
  };
  const now = new Map<Box, Box>();
  // Of one answer kept under two messages, the one asked last has it, as everywhere (request-one-answer.ts).
  const answered = all.filter((b) => b.messages.length > 0 && !b.part && (!!b.text?.trim() || !!b.live || b.kind === 'decision'));
  // What the node said on a thread it opened, before he wrote: with its first post, else on the first box of the card.
  const post = opener?.replies?.length ? openerBoxOf(boxes) : undefined, first = post && post.key !== 'opener' && asksAlone(keptOnPost(t)) && anothers(post, t) ? undefined : post;
  const mores = new Map<Box, NonNullable<Box['more']>>();
  // What the thread keeps under a message (or its first post), as answers and as news on the way. One decision that still asks him is its own box.
  const keptOf = (id: string): { answers: ThreadReply[]; notes: ThreadReply[] } => {
    const m = byId.get(id);
    const kept = (id === 'opener' ? opener : m)?.replies ?? [], replies = kept.filter((r) => !isOpenerCopy(r) && !gone(r) && !(r.kind === 'ask' && asksNow(r, kept, t)));
    const newest = m && replies.length ? stored(m) : undefined;
    const answers = (r: ThreadReply): boolean => (r.name === newest?.name && r.at === newest.at)
      // Off the page's answers only on the agent's word that it was wrong, never on the store's that a slot was written again.
      || (isAnswerToHim(r) && !replies.some((x) => x.corrects && x.replaces === r.name));
    return { answers: replies.filter(answers), notes: replies.filter((r) => !answers(r)) };
  };
  // His own act on it, or on a later one under the same message: never a read the store wrote by itself (`done`, `legacy`, the message's readAt).
  // One a later reply says again (`in`, src/core/org/thread-covered.ts) is no longer his to read either: that one alone.
  const readOf = (id: string, r: ThreadReply): boolean => ((id === 'opener' ? opener : byId.get(id))?.replies ?? [])
    .some((x) => (x.acted?.in ? x.name === r.name && x.at === r.at : hisOwnAct(x.acted?.how) && x.at >= r.at));
  const idsOf = (b: Box): string[] => [...(b === first ? ['opener'] : []), ...b.messages.map((m) => m.id)];
  const holders = [...answered, ...(first && !answered.includes(first) ? [first] : [])].sort((x, y) => (y.asked ?? y.at).localeCompare(x.asked ?? x.at));
  const every = holders.flatMap((b) => idsOf(b).flatMap((id) => keptOf(id).answers));
  // The card's own last word holds `r` without its older words: the newest reply that says it.
  const isLastWord = (r: ThreadReply, words: string): boolean => all.some((d) => d.kind === 'update' && !d.messages.length && flat(ownPart(d.text ?? '')) === words)
    && !every.some((x) => x.at > r.at && flat(ownPart(x.text)) === words);
  // The older words a write kept at the end of a reply (ownPart): said by a box of the card or an answer of their own, else with it.
  // Only what stands nowhere: its own words may be another box's, the note one of them carries (`b`: whose own words they are is drawn whole).
  const wordsOf = (r: ThreadReply, b: Box): string => {
    const head = ownPart(r.text) || r.ask?.trim() || '';
    const said = (n: string): boolean => drawn.some((d) => saysNote(d, n)) || every.some((x) => x !== r && saysNote(ownPart(x.text), n));
    // The card draws several as one, so they are looked for together first.
    const { note } = splitEarlier(r.text);
    const left = !note || said(note) ? [] : notesIn(r.text).filter((n) => !said(n));
    const own = left.length > 0 && flat(head) !== flat(ownPart(b.text ?? '')) && drawn.some((d) => within(d, head)) && !putQuestion(r) ? '' : head;
    // The card's own last word is this very message: its older words stand with it there (request-older-words.ts), never as a second one to read.
    if (!own && isLastWord(r, flat(head))) return '';
    return [own, ...left.map((n) => `${earlierHeadFor(head, n)} ${n}`)].filter(Boolean).join('\n\n');
  };
  // Of one moment (a turn that said several), the order they are stored in is the order they were said.
  const nthStored = new Map([opener, ...t.messages].flatMap((m) => (m as Msg | undefined)?.replies ?? []).map((r, i) => [r, i]));
  const newestFirst = (x: ThreadReply, y: ThreadReply): number => y.at.localeCompare(x.at) || (nthStored.get(y) ?? 0) - (nthStored.get(x) ?? 0);
  const nth = new Map<object, number>();
  const put = (to: Box, r: ThreadReply, text: string, as: { whole?: true; note?: true }) => {
    const one = { at: r.at, text, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}), ...(putQuestion(r) ? { askOf: questionNameOf(r) } : {}), ...as };
    nth.set(one, nthStored.get(r) ?? 0);
    mores.set(to, [...(mores.get(to) ?? []), one]);
  };
  for (const b of holders) {
    for (const id of idsOf(b).reverse()) {
      // Newest first: of two that say the same, or one inside the other, the later one stands.
      for (const r of keptOf(id).answers.sort(newestFirst)) {
        const text = wordsOf(r, b);
        if (!text || stands(b, r, text)) continue;
        drawn.push(text);
        nowSaid(b, text, r.at, putQuestion(r) ? r : undefined);
        // A later copy that holds the box's own words is drawn in their place (one said before them is no copy of them: its key is not theirs); the box keeps its words, which its Acknowledge and status go by.
        const holds = (x: Box): boolean => x.kind !== 'decision' && !x.live && !!x.text?.trim() && !mores.get(x)?.some((y) => y.whole) && (r.at >= x.at || sameEnd(r.at, x.at)) && !apart(r, questionSaid(x, x, t)) && within(text, x.text);
        put(b, r, text, holds(b) ? { whole: true } : {});
      }
    }
  }
  // After every answer has its place: a note says only what none of them does.
  for (const b of holders) for (const id of idsOf(b).reverse()) for (const r of keptOf(id).notes.sort(newestFirst)) {
    const text = ownPart(r.text) || r.ask?.trim() || '';
    if (!text || stands(b, r, text)) continue;
    drawn.push(text);
    nowSaid(b, text, r.at, putQuestion(r) ? r : undefined);
    put(b, r, text, readOf(id, r) ? { note: true } : {});
  }
  for (const [b, more] of mores) now.set(b, { ...b, more: more.sort((x, y) => x.at.localeCompare(y.at) || nth.get(x)! - nth.get(y)!) });
  if (!now.size && !old.size) return boxes;
  const nowOf = (b: Box): Box => { const as = now.get(b) ?? b; return old.has(b) ? without(as) : as; };
  return { decision: boxes.decision && nowOf(boxes.decision), open: boxes.open.map(nowOf), earlier: boxes.earlier.map(nowOf) };
}

/** `b` without the stored answers `shown` draws already beside it (a greyed picture of it, or the part held above). */
export function saysLess<M extends ViewMessage>(b: CardBox<M>, shown: Pick<CardBox<M>, 'text' | 'more'>): CardBox<M> {
  if (!b.more) return b;
  const says = [shown.text ?? '', ...(shown.more ?? []).map((r) => r.text)].map(flat);
  const more = b.more.filter((r) => !says.includes(flat(r.text)));
  if (more.length === b.more.length) return b;
  const { more: _more, ...rest } = b;
  return more.length ? { ...rest, more } : rest;
}

/** The box whose words stand as the Response: itself, or the copy that holds them whole. */
export const ownWords = <M extends ViewMessage>(b: CardBox<M>): CardBox<M> => { const r = b.live ? undefined : b.more?.find((x) => x.whole); return r ? moreBox(b, r) : b; };
/** The rest of its answers, in time: before its own words, and after them. */
export function besideOwn<M extends ViewMessage>(b: CardBox<M>): { before: CardBox<M>[]; after: CardBox<M>[] } {
  const own = ownWords(b);
  const rest = (b.more ?? []).filter((r) => own === b || r !== b.more!.find((x) => x.whole));
  // Words still being written are the newest.
  const early = (r: { at: string }): boolean => !!b.live || r.at <= own.at;
  return { before: rest.filter(early).map((r) => moreBox(b, r)), after: rest.filter((r) => !early(r)).map((r) => moreBox(b, r)) };
}

/** One of those answers as the box whose words are drawn: its files and pictures open from the session that wrote it. */
export const moreBox = <M extends ViewMessage>(b: Pick<CardBox<M>, 'key' | 'ackId' | 'messages'>, r: NonNullable<CardBox<M>['more']>[number]): CardBox<M> => ({
  key: b.key, ackId: b.ackId, kind: 'answer', messages: b.messages, text: r.text, at: r.at, ack: null, ...(r.decided ? { decided: r.decided } : {}), ...(r.chose ? { chose: r.chose } : {}), ...(r.answered ? { answered: r.answered } : {}), ...(r.over ? { over: r.over } : {}), ...(r.note ? { note: true as const } : {}), ...(r.none ? { none: true as const } : {}), ...(r.asks ? { asks: true as const } : {}), ...(r.askOf ? { askOf: r.askOf } : {}), exchange: { n: 0, messages: b.messages, answer: { text: r.text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) }, known: true },
});

/** `b` without the words another box has: the last thing it was answered besides, else his words alone, waiting for nothing. */
export function without(b: Box): Box {
  const own = [...(b.more ?? [])].reverse().find((r) => !r.note);
  const more = b.more?.filter((r) => r !== own);
  const kept = { key: b.key, ackId: b.ackId, messages: b.messages, ...(b.asked ? { asked: b.asked } : {}), ...(b.handedTo ? { handedTo: b.handedTo } : {}), waits: false as const, ...(more?.length ? { more } : {}) };
  // Its files and pictures open from the session that wrote it (moreBox).
  return own ? { ...moreBox(b, own), ...kept, filed: 'reply' } : { ...kept, kind: 'waiting', at: b.asked ?? b.at, ack: null };
}
