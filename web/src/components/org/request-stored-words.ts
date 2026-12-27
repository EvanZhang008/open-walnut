/**
 * Words stored as a reply are drawn where that reply is stored, once, with its status and its key (experiment
 * threads_request_response; 2026-12-26, counted on his open cards: 55 answers stood under a later question, 4 of them not
 * read). Beside its replies a message of his still has the one place an answer had before them (`answer`), and the card's
 * boxes are made by it. With the words of another message's reply in it, a second later, that reply moved to the other
 * Request: the question looked unanswered, and the other said an answer it never got. So, before anything else is drawn:
 *
 *   one reply filed under two of his messages   stands under the newest of them, where the store keeps one filed today
 *                                               (`for`: thread-requests-replies.ts storedOnce, thread-one-of-two.ts); the
 *                                               other says which Request has it (answeredWith), beside what else it was told,
 *                                               and one press reads both. Two turns' replies are two, however short and close
 *   the old place says another message's reply, the box says its own message's last reply, else nothing
 *   or a part of it, of the same moment
 *   the old place says what no reply says       drawn as before: an answer not filed as a reply yet is an answer to him, and
 *                                               stands nowhere else (2026-12-26, a review: four such went off the page)
 *   the same, with the whole decision in it     one message with that decision, so the decision's box says it whole
 *   one reply filed under the first post too    stands under the message of his it answers, one press reads both. The post draws
 *   (one write, two records)                    what else is stored under it, or nothing
 *   the card's summary, held whole by the       a turn's reply that says its update again and more is stored as one: no box of
 *   reply that came with it                     its own beside it. One he read before the summary came holds nothing back
 *
 * No words go from a box unless a reply on the thread holds them all. What is read or answered stays the server's word; a
 * thread it serves no status for is drawn as before. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { SAME_END_MS, sameEnd, twoTurns, type FromWrite } from '../../../../src/core/org/one-reply';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { actedOn, isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { Status5 } from '../../../../src/core/org/thread-status5';
import { asksNow } from './decision-ended';
import { within } from './request-more-answers';
import { ownPart, requestHeads, storedAlone } from './request-runs';
import { withoutUnnamed } from './request-unnamed';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { req?: number; reqNode?: string; reactsTo?: unknown; replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;
type Said = { m: Msg; r: ThreadReply };
type Post = NonNullable<OrgThread['opener']> & { replies?: ThreadReply[] };
/** What a reply says to him: its words, or its question where it has none. */
const bodyOf = (r: ThreadReply): string => ownPart(r.text).trim() || r.ask?.trim() || '';
const wordsOf = (text: string | undefined): string => flat(ownPart(text ?? ''));

interface Kept {
  /** The thread with each reply under one message of his alone, and none of those under the first post too. */
  kept: OrgThread;
  /** The first post is a reply to him by the same write, which stands under what he asked. */
  postIsReply: boolean;
  /** The message that has the reply, for each it was taken from. */
  homes: ReadonlyMap<string, string>;
  /** The message with a reply that answers this Request too (`for`), by requestOf. */
  also: ReadonlyMap<string, string>;
  /** Every reply under a message of his, by its words. */
  by: ReadonlyMap<string, readonly Said[]>;
  /** The same, each with when it was said. */
  all: ReadonlyArray<Said & { ms: number }>;
  /** One reply, filed twice a moment apart: the same words later, or after he wrote again, or from another turn, are another. */
  near: (a: FromWrite, b: FromWrite) => boolean;
  /** He wrote nothing after `from`, up to `to`. */
  quiet: (from: string, to: string) => boolean;
}
const requestOf = (m: Msg, req = m.req): string => `${m.reqNode ?? ''}#${req}`;
/** Read once a thread, however many of its boxes ask. */
const KEPT = new WeakMap<OrgThread, Kept>();
const keptOf = (t: OrgThread): Kept => { const had = KEPT.get(t); if (had) return had; const made = repliesOnce(t); KEPT.set(t, made); return made; };

function repliesOnce(t: OrgThread): Kept {
  const msgs = t.messages as readonly Msg[], his = msgs.map((m) => m.at).sort();
  // How many he had sent by then.
  const sentBy = (at: string): number => { let lo = 0, hi = his.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (his[mid]! <= at) lo = mid + 1; else hi = mid; } return lo; };
  const quiet: Kept['quiet'] = (from, to) => sentBy(to) <= sentBy(from);
  const near: Kept['near'] = (a, b) => sameEnd(a.at, b.at) && !twoTurns(a, b) && (a.at < b.at ? quiet(a.at, b.at) : quiet(b.at, a.at));
  const by = new Map<string, Said[]>(), also = new Map<string, string>(), every: Array<Said & { ms: number }> = [];
  for (const m of msgs) for (const r of m.replies ?? []) {
    const k = wordsOf(r.text), had = by.get(k);
    if (!k) continue;
    if (had) had.push({ m, r }); else by.set(k, [{ m, r }]);
    every.push({ m, r, ms: Date.parse(r.at) });
    for (const no of r.for ?? []) if (no !== m.req && !also.has(requestOf(m, no))) also.set(requestOf(m, no), m.id);
  }
  const homes = new Map<string, string>(), gone = new Set<ThreadReply>(), answers = new Map<ThreadReply, ThreadReply>();
  // The one the store would leave: under the newest that asked, one that answers none of his (`noAnswer`) last of all.
  const rank = ({ m, r }: Said): number => (r.noAnswer ? 2 : 0) + (m.reactsTo ? 1 : 0), at = new Map(msgs.map((m, i) => [m.id, i]));
  // The older words one carries at its end go with it only where another says them.
  const carries = (r: ThreadReply, home: ThreadReply): boolean => { const { note } = splitEarlier(r.text); return !!note && !within(home.text, note) && ![...by.values()].some((xs) => xs.some((x) => x.r !== r && within(x.r.text, note))); };
  // An old place that says the reply and more, which no reply says: the longer words stand there, and that one stays.
  const saysMore = ({ m: { answer: a }, r }: Said): boolean => !!a && a.text !== r.text && sameEnd(a.at, r.at) && !by.has(wordsOf(a.text)) && within(a.text, r.text);
  for (const all of by.values()) {
    // A question put to him is a decision, with a box of its own.
    const left = all.length > 1 ? all.filter((x) => x.r.kind !== 'ask' && !saysMore(x)).sort((a, b) => rank(a) - rank(b) || at.get(b.m.id)! - at.get(a.m.id)!) : [];
    while (left.length > 1) {
      const home = left.shift()!;
      for (const x of left.filter(({ m, r }) => m !== home.m && near(r, home.r) && !carries(r, home.r))) {
        left.splice(left.indexOf(x), 1);
        gone.add(x.r);
        homes.set(x.m.id, home.m.id);
        // Told of one and the answer of the other: that answer, as the store makes them one.
        if (isTold(home.r) && !isTold(x.r)) answers.set(home.r, x.r);
      }
    }
  }
  const as = (r: ThreadReply): ThreadReply => { const x = answers.get(r); if (!x) return r; const { told: _told, acted: _acted, ...own } = r; return { ...own, kind: x.kind, ...(x.acted ? { acted: x.acted } : {}) }; };
  // One write filed under a message of his and under the first post: he asked, so it stands under what he asked (2026-12-26: an
  // answer he had not read was drawn in the first post alone, for that card had more stored under its post).
  const post = t.opener as Post | null | undefined, copy = post?.replies?.find(isOpenerCopy);
  const answersHim = (text: string, from: FromWrite): boolean => !!by.get(wordsOf(text))?.some(({ r }) => r.kind !== 'ask' && !isTold(r) && !r.noAnswer && sameEnd(r.at, from.at) && !twoTurns(r, from));
  const left = post?.replies?.filter((r) => isOpenerCopy(r) || r.kind === 'ask' || !answersHim(r.text, r)), postIsReply = !!post && answersHim(post.text, { ...copy, at: post.at });
  const opened = left && left.length < post!.replies!.length ? { opener: { ...post, replies: left } } : null;
  const kept = !gone.size && !opened ? t : { ...t, ...opened, messages: !gone.size ? t.messages : msgs.map((m) => (m.replies?.some((r) => gone.has(r) || answers.has(r)) ? { ...m, replies: m.replies.filter((r) => !gone.has(r)).map(as) } : m)) } as OrgThread;
  return { kept, postIsReply, homes, also, by, all: every, near, quiet };
}

/** The message of his whose Request shows what `b` was answered with: the same reply filed under both, or one said as an answer to both (`for`). */
export function answeredWith(t: OrgThread, b: Pick<Box, 'messages'>): string | undefined {
  const { homes, also } = keptOf(t);
  return (b.messages as readonly Msg[]).map((m) => homes.get(m.id) ?? (m.req === undefined ? undefined : also.get(requestOf(m)))).filter(Boolean).pop();
}

type Mine = (x: Said) => boolean;
const ofOthers = (xs: readonly Said[] | undefined, mine: Mine, slot: FromWrite, near: Kept['near']): boolean => !!xs?.some((x) => !mine(x) && near(x.r, slot));
/** The words in the old place of a message (`slot`) are the reply of another one, whole or a part of it, of the same moment. */
const ofAnother = ({ by, all, near }: Pick<Kept, 'by' | 'all' | 'near'>, mine: Mine, slot: FromWrite, words: string, ms: number): boolean =>
  ofOthers(by.get(words), mine, slot, near) || ofOthers(all.filter((x) => Math.abs(x.ms - ms) <= SAME_END_MS && saysNote(x.r.text, words)), mine, slot, near);

/** The old place of `m` says only what another message of his was answered with, so nothing stands under `m` (asStored). */
export function saysAnothers(t: OrgThread, m: OrgThreadMessage): boolean {
  const a = m.answer, words = wordsOf(a?.text);
  return !!a && !!words && !splitEarlier(a.text!).note && ofAnother(keptOf(t), (x) => x.m.id === m.id, a as FromWrite, words, Date.parse(a.at));
}

/** Two boxes with these same words have them of two turns (one-reply.ts twoTurns): two answers, never one drawn twice. */
export function ofTwoTurns(t: OrgThread, a: Pick<Box, 'messages' | 'text'>, b: Pick<Box, 'messages'>): boolean {
  const said = keptOf(t).by.get(wordsOf(a.text)) ?? [], under = (x: Pick<Box, 'messages'>): Said[] => said.filter(({ m }) => x.messages.some((y) => y.id === m.id));
  return said.length > 1 && under(a).some((x) => under(b).some((y) => twoTurns(x.r, y.r)));
}

/** A card's boxes with each reply where the thread keeps it, and the thread as the rest of the drawing reads its replies (`kept`, with only the answers his messages have; `whole`: with the words that answer none of them too, each drawn in a box of its own by request-unnamed.ts; which messages are one Request is read of `t` itself). */
export function asStored(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): { boxes: CardBoxes<OrgThreadMessage>; kept: OrgThread; whole: OrgThread } {
  const served = (t as { status5?: Status5 }).status5;
  if (!served) return { boxes, kept: withoutUnnamed(t), whole: t };
  const { kept: whole, postIsReply, by, all, near, quiet } = keptOf(t), kept = withoutUnnamed(whole);
  const byId = new Map((kept.messages as readonly Msg[]).map((m) => [m.id, m]));
  const owed = new Set(served.unanswered);
  const last = storedAlone(!!boxes.decision, true);
  let heads: ReturnType<typeof requestHeads> | undefined;
  const headOf = (id: string): string | undefined => (heads ??= requestHeads(t)).get(id)?.id;
  // As they stand first: the look inside longer words is for what is left.
  const holds = (m: Msg | undefined, text: string, words: string): boolean => !!m?.replies?.length && (!!by.get(words)?.some((x) => x.m.id === m.id && m.replies!.some((r) => r.name === x.r.name && r.at === x.r.at))
    || m.replies.some((r) => within(r.text, text) || within(r.ask ?? '', text)));
  const settled = (b: Box): Box => (owed.has(b.messages[b.messages.length - 1]!.id) ? b : { ...b, waits: false as const });
  const bare = ({ text: _text, entry: _entry, seen: _seen, waits: _waits, ...b }: Box): Box => settled({ ...b, kind: 'waiting', at: b.asked ?? b.at, ack: null });
  // `b` with the words of its message `at`. Filed at one moment under two Requests, the two are one box of the card, whose words go to the last of them: cut after the one that has them.
  const upTo = (b: Box, at: number, text: string): Box[] => {
    const next = b.messages.length < 2 ? -1 : b.messages.findIndex((m, i) => i > at && headOf(m.id) !== headOf(b.messages[at]!.id));
    if (next < 0 || b.messages.slice(next).some((m) => holds(byId.get(m.id), text, flat(text)))) return [b];
    const part = (messages: OrgThreadMessage[]): Box => ({ ...b, key: messages[0]!.id, ackId: messages[messages.length - 1]!.id, messages, asked: messages[0]!.at, ...(b.exchange ? { exchange: { ...b.exchange, messages } } : {}) });
    const first = part(b.messages.slice(0, next));
    return [{ ...first, ack: b.ack && { ...b.ack, id: first.ackId } }, ...own(bare(part(b.messages.slice(next))))];
  };
  // `b` saying the reply `r` of its own.
  const saying = (b: Box, r: NonNullable<ReturnType<typeof last>>): Box => {
    const { entry: _entry, seen: _seen, waits: _waits, ack, ...rest } = b;
    const answer = { text: r.text.trim() || r.ask!.trim(), at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) };
    const now: Box = { ...rest, kind: r.atWork ? 'holding' : 'answer', text: answer.text, at: r.at, filed: r.atWork ? 'work' : 'reply', ack: ack && !r.atWork ? { ...ack, at: ack.at > r.at ? ack.at : r.at } : null, ...(b.exchange ? { exchange: { ...b.exchange, answer } } : {}) };
    return r.atWork ? settled(now) : now;
  };
  /** `b`, a box with no words, as two: its first `n` messages, and the rest. */
  const cutAt = (b: Box, n: number): [Box, Box] => {
    const [messages, rest] = [b.messages.slice(0, n), b.messages.slice(n)];
    return [{ ...b, messages, ackId: messages[n - 1]!.id }, { ...b, key: rest[0]!.id, messages: rest, asked: rest[0]!.at, at: rest[0]!.at }];
  };
  // A box with no words keeps what was said on the way to its newest message with any ("On it."), though its answer stands with another Request. What he asked after that waits on.
  const own = (b: Box): Box[] => {
    const told = b.messages.map((m) => { const x = byId.get(m.id); return x && last(x); }), to = told.map(Boolean).lastIndexOf(true) + 1, r = told[to - 1];
    // One answered in another Request waits for nothing, whatever he asked next.
    const elsewhere = b.messages.findIndex((m, i) => i < b.messages.length - 1 && !owed.has(m.id) && !!answeredWith(t, { messages: [m] }));
    if (elsewhere >= 0) { const [first, rest] = cutAt(b, elsewhere + 1); return [...own(first), ...own(rest)]; }
    if (!r?.atWork) return [!r && b.waits !== false && answeredWith(t, b) ? settled(b) : b];
    if (to === b.messages.length) return [saying(b, r)];
    const [first, rest] = cutAt(b, to);
    return [saying(first, r), rest];
  };
  let decision = boxes.decision;
  const one = (b: Box): Box[] => {
    if (!b.messages.length || b.live || b.part || b.kind === 'decision') return [b];
    const text = ownPart(b.text ?? ''), words = flat(text);
    if (!words) return own(b);
    const its = b.messages.map((m) => byId.get(m.id));
    const old = its.reduce((was, m, i) => (!!m?.answer && (m.answer.text === b.text || wordsOf(m.answer.text) === words) ? i : was), -1), slot = old < 0 ? b : { ...its[old]!.answer!, at: b.at }, ms = Date.parse(b.at);
    const { note } = splitEarlier(b.text!);
    const mine = ({ m }: Said): boolean => b.messages.some((x) => x.id === m.id);
    const from = (xs: readonly Said[] | undefined): boolean => ofOthers(xs, mine, slot, near);
    // Its own reply says these words, unless that one is of another moment and the very same words of this moment are another message's reply
    // (2026-12-26: "Done." said twice, the one he had not read was drawn under his next message, which had a "Done." of its own later).
    const twin = !note && from(by.get(words)) && !by.get(words)!.some((x) => mine(x) && sameEnd(x.r.at, slot.at));
    const at = twin ? -1 : its.findIndex((m) => holds(m, text, words));
    // What it was told on the way, its answer with another Request: waiting for nothing where the server says so.
    if (at >= 0) return upTo(b.kind === 'holding' && b.waits !== false && answeredWith(t, b) ? settled(b) : b, at, text);
    const elsewhere = !note && ofAnother({ by, all, near }, mine, slot, words, ms);
    // The decision and more, of one moment: one message, said whole by the decision's box.
    const decided = !elsewhere && !note && !!decision?.text?.trim() && sameEnd(decision.at, b.at) && within(text, decision.text.trim());
    if (!elsewhere && !decided) return [b];
    if (decided) decision = { ...decision!, text };
    const r = its[old] && last(its[old]!);
    if (!r) return own(bare(b));
    const now = saying(b, r);
    return upTo(now, old, now.text!);
  };
  // The card's summary that the reply it came with holds whole, with more: filed into it, so said there (its own words alone find their reply later: request-runs.ts withUpdatesUnder).
  const post = (t.opener as { replies?: ThreadReply[] } | null | undefined)?.replies ?? [];
  const cameWith = (r: ThreadReply, b: Box): boolean => sameEnd(r.at, b.at) || (r.at > b.at && quiet(b.at, r.at));
  const inReply = (b: Box): boolean => {
    if (b.kind !== 'update' || b.messages.length || b.live || served.boxes?.description) return false;
    const words = wordsOf(b.text), holder = (r: ThreadReply): boolean => !isOpenerCopy(r) && cameWith(r, b) && within(r.text, b.text!.trim());
    return !!words && !by.has(words) && !post.some((r) => wordsOf(r.text) === words) && (post.some(holder) || [...byId.values()].some((m) => m.replies?.some(holder)));
  };
  // The first post that is a reply to him by the same write draws nothing of its own. What else is stored under it, and no other box says, keeps its box: from the first of it on, open while he has any of it to read.
  const itsBox = (b: Box): boolean => postIsReply && b.kind === 'opener' && !b.messages.length && !b.live, was = [...boxes.open, ...boxes.earlier].find(itsBox);
  const saidBeside = (r: ThreadReply): boolean => [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier].some((b) => !itsBox(b) && !!b.text && sameEnd(b.at, r.at) && within(b.text, bodyOf(r)));
  const others = !was ? [] : ((whole.opener as Post).replies ?? []).filter((r) => !isOpenerCopy(r) && !(r.kind === 'ask' && asksNow(r, post, t)) && !saidBeside(r)).sort((x, y) => x.at.localeCompare(y.at));
  const rest: Box[] = was && others[0] ? [{ key: was.key, ackId: was.ackId, kind: was.kind, messages: [], text: bodyOf(others[0]), at: others[0].at, ack: null }] : [], unread = others.some((r) => !actedOn(r));
  const drawnOf = (list: readonly Box[], its: readonly Box[]): Box[] => [...its, ...list.filter((b) => !inReply(b) && !itsBox(b))].flatMap(one);
  const [open, earlier] = [drawnOf(boxes.open, unread ? rest : []), drawnOf(boxes.earlier, unread ? [] : rest)];
  const same = decision === boxes.decision && open.length === boxes.open.length && earlier.length === boxes.earlier.length && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i]);
  return { boxes: same ? boxes : { ...boxes, decision, open, earlier }, kept, whole };
}
