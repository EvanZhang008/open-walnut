/**
 * Each Response of a Request is a message with a status and an Acknowledge of its own: on a card
 * with several of them, one already acknowledged must say so and no message may lose its status. A piece is what the
 * card draws: a box's own words, or one of the answers beside them (request-more-answers.ts). Here each is matched with the
 * replies the thread stores for it, whose status the server serves (`status5.messages`), so its word is that reply's and its
 * press names exactly that one (thread-requests.ts replyBox). The same reply filed under another question is read with it.
 * Pure.
 */
import { exchangesOf } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd, twoTurns } from '../../../../src/core/org/one-reply';
import { hisOwnAct, replyBox, requestsOf, type RequestThread, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { standsIn as saidWhole } from '../../../../src/core/org/thread-text-stands';
import { unrecordedOf } from '../../../../src/core/org/thread-unrecorded';
import { replyOfSummary } from '../../../../src/core/org/thread-one-wording';
import { ackedWithoutPick } from '../../../../src/core/org/thread-picked';
import { STATUS5_WORDS, type MessageStatus5, type Status5 } from '../../../../src/core/org/thread-status5';
import { summaryHead } from '../../../../src/core/org/which-message';
import { replyStatusOf } from './conversation-status';
import { asksNow, endSaid, endedOf, endedWord, putBackOf, type Ended } from './decision-ended';
import { askedAs, gaveTo, questionNameOf } from './kept-question';
import { otherQuestion, within } from './request-more-answers';
import { ownPart } from './request-runs';
import { REPLIED_WORD } from './stay-words';
import { flat, type CardBox } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Holds = { id: string; req?: number; reqNode?: string; replies?: ThreadReply[] };
/** What an answer is known by on its card: its request's number and its name; the first post, and one of a thread with no numbers, by the box the store reads it by. Pure. */
export const replyIdOf = (m: Holds, r: Pick<ThreadReply, 'name'> & Parameters<typeof isOpenerCopy>[0]): string =>
  (m.req !== undefined && !isOpenerCopy(r) ? replyBox({ req: m.req, ...(m.reqNode ? { node: m.reqNode } : {}), name: r.name }) : m.id);
const POST = 'opener', SUMMARY = 'description';

export interface Each {
  /** What it says of itself; none: the thread keeps no such reply, or serves no status. */
  status?: MessageStatus5;
  /** A question that waits on him no more: how it ended; any message Walnut put back: that. */
  ended?: Ended;
  /** The question it put to him, as the thread keeps it beside its words. */
  ask?: string;
  /** The other replies its Acknowledge reads, by id: its copies, and older ones its words say whole. */
  holds?: string[];
  /** The question that stands it is, as the thread keeps it. */
  stands?: { id?: string; at: string };
  /** The question it is (askedAs). */
  asks?: string;
  /** What its Acknowledge names: the replies of it he has not read. */
  acks: Array<{ id: string; at: string; words?: string }>;
  /** Its own name for a press, read or not: his Undo finds the press by it. */
  own?: { id: string; at: string; words?: string };
  /** He is through with it: what "Mark unread" names, its copies with it. */
  unread?: string[];
  /** The one reply it is, as a send from it names it (core/org/box-ref.ts `reply`): none for a question he is asked. */
  reply?: { id: string; at: string };
  /** What he did with it was write back, a short "ok, thanks" too: it says so, not "Acknowledged". */
  replied?: true;
  /** It only tells how the work goes, beside a question of his nobody answered, or its task's report said other words in its place (ThreadReply.stoodUnder), and he pressed nothing on it: it never says "Acknowledged", and neither does the line it is in. */
  untouched?: true;
  /** He is through with it by no press of his (words that only tell, or what the task's own later word ended): a line of it counts an update. */
  passed?: true;
  /** The node said a newer message takes its place (core/org/thread-covered.ts, thread-settled-list.ts). */
  later?: true;
  /** The thread keeps no record of it (a first post whose own is gone from a long thread), so nothing says a status of it, and no answer he has not read says these words. */
  unkept?: true;
}

/** A message a newer one took the place of (its words again, in short, or what is so now): he pressed nothing, so never "Acknowledged". */
export const SEE_NEWER_WORD = 'See newer message';
export const eachWord = (s: MessageStatus5, ended?: Ended, replied = false, later = false): string =>
  (s !== 'acknowledged' ? STATUS5_WORDS[s] : ended ? endedWord(ended) : replied ? REPLIED_WORD : later ? SEE_NEWER_WORD : STATUS5_WORDS[s]);

interface Held { holders: readonly Holds[]; readAs: ReadonlyMap<ThreadReply, ThreadReply> }
const AS_STORED: Held['readAs'] = new Map();
/**
 * What keeps the thread's replies: each message of his and the first post, with those its stored words read as where it has
 * no number yet. `readAs`: each as the server judges it (thread-requests.ts requestsOf), where that is not as it is stored;
 * read only on a thread with a reply from before ids or numbers, for any other goes by its id.
 */
function heldBy(t: OrgThread): Held {
  const kept: Holds[] = [...(t.messages as readonly Holds[]), ...(t.opener ? [{ ...(t.opener as object), id: POST } as Holds] : [])];
  if (kept.every((m) => m.req !== undefined && !m.replies?.some((r) => !r.id))) return { holders: kept, readAs: AS_STORED };
  const views = requestsOf(t as unknown as RequestThread), readAs = new Map<ThreadReply, ThreadReply>();
  const holders = kept.map((m): Holds => {
    const v = views.find((x) => (m.id === POST ? !x.messageIds.length : x.messageIds.includes(m.id)));
    if (m.req === undefined && !m.replies?.length && v?.derived && (m.id === POST || v.messageIds[v.messageIds.length - 1] === m.id)) return { ...m, replies: v.replies };
    for (const r of m.replies ?? []) { const as = v?.replies.find((x) => x.name === r.name && x.at === r.at); if (as && as !== r) readAs.set(r, as); }
    return m;
  });
  return { holders, readAs };
}

/** The question that still stands which the piece `p` is, by its name (request-decided.ts withQuestionAtHome), and the message it was put under; none: it is no such piece. */
function standsIn(p: Pick<Box, 'asks' | 'askOf'>, t: OrgThread, holders: readonly Holds[]): { r: ThreadReply; under: string } | undefined {
  return p.asks && holders.flatMap((m) => (m.replies ?? []).filter((r) => questionNameOf(r) === p.askOf && asksNow(r, m.replies!, t)).map((r) => ({ r, under: m.id }))).at(-1);
}
/** The thread as it asks the question the piece `p` of box `b` says; none: it says no question that stands. */
export function askedIn(t: OrgThread, b: Pick<Box, 'messages'>, p: Pick<Box, 'text' | 'asks' | 'askOf'>): OrgThread | undefined {
  const x = p.asks && standsIn(p, t, heldBy(t).holders);
  return x ? askedAs(t, x.r, x.under) : undefined;
}

/** The piece drawn here says the card's summary, or holds it: a box is given words, not which message they are. */
const saysSummary = (t: OrgThread, text: string): boolean => { const own = flat(summaryHead(t)); return !!own && (flat(ownPart(text)) === own || saidWhole(own, text)); };
/** The piece `p` of box `b` (its own words, or one beside them) as the thread's replies have it. */
export function eachOf(t: OrgThread, b: Pick<Box, 'messages'>, p: Pick<Box, 'text' | 'at' | 'live' | 'asks' | 'askOf' | 'none'> & Partial<Pick<Box, 'ack'>>): Each {
  const served = (t as { status5?: Status5 }).status5?.messages;
  // An older server's: no message has a status, and a question it keeps open is one all the same.
  const kept = !served && p.asks ? standsIn(p, t, heldBy(t).holders) : undefined;
  if (!served || p.live || !p.text?.trim()) return { acks: [], ...(kept ? { asks: questionNameOf(kept.r) } : {}) };
  const words = ownPart(p.text);
  const mine = new Set(b.messages.map((m) => m.id));
  const { holders, readAs } = heldBy(t);
  // The question he is asked, on a card with no box for it: a message that needs him, and none he acknowledges.
  const stands = standsIn(p, t, holders);
  // One he answered on another card while he looks at this one (kept-question.ts withGave): it waits no more, and says what he picked.
  const gave = stands && gaveTo(t, stands.r), pick = gave?.acted?.pick?.label;
  if (gave) return { status: 'acknowledged', ...(ackedWithoutPick(gave) ? {} : { ended: { how: 'replied', ...(pick ? { pick } : {}) } }), acks: [], asks: questionNameOf(stands.r) };
  if (stands) return { status: replyStatusOf(t as Parameters<typeof replyStatusOf>[0], stands.r, true), stands: { ...(stands.r.id ? { id: stands.r.id } : {}), at: stands.r.at }, acks: [], asks: questionNameOf(stands.r) };
  // Every message has a status, so the reader can tell what still waits on them. Not the question that
  // stands, which its own box asks.
  const of = holders.flatMap((m) => (m.replies ?? []).filter((r) => r.name && !asksNow(r, m.replies!, t)).map((r) => ({ m, r })));
  const says = (r: ThreadReply): boolean => flat(ownPart(r.text)) === flat(words);
  // Words that name none of his messages are in none of his boxes, wherever they are kept (request-unnamed.ts).
  const on = ({ m, r }: (typeof of)[number]): boolean => (r.noAnswer ? !mine.size : mine.has(m.id));
  const under = of.filter((x) => on(x) || (!mine.size && x.m.id === POST));
  // By its words first: two answers written at one moment are two messages, and a press on one never reads the other. By the time only where no reply says these words as they stand (cut or rewritten since).
  // A question is itself by its name: another one with the same explanation is another message, with an end and an answer of its own.
  const asked = p.askOf === undefined ? undefined : of.find(({ r }) => questionNameOf(r) === p.askOf);
  const others = (r: ThreadReply): boolean => !!asked && otherQuestion(asked.r, r, asked.m.replies!);
  // Said, taken back and said again, two replies have the same words: it is the one its own mark names, else the one of its moment, never just the first.
  const itsOwn = ({ m, r }: (typeof of)[number]): number => (p.ack?.id === replyIdOf(m, r) ? 0 : r.at === p.at ? 1 : 2);
  const said = asked ? [asked] : under.filter(({ r }) => says(r)).sort((x, y) => itsOwn(x) - itsOwn(y));
  // The summary no reply records is a message too, and the server's word for it is its box's (thread-status5.ts unreadUnrecorded): never
  // that of a reply of its moment (one written with the first post would say "Acknowledged" with no key, over a card that says "Needs you").
  const boxes = (t as { status5?: Status5 }).status5?.boxes;
  const summed = !said.length && boxes?.[SUMMARY] === 'read' && saysSummary(t, p.text);
  // Words the thread's own list has with no reply that says them (thread-unrecorded.ts) are a message by themselves, never the one of their moment: it counts both.
  const bare = said.length || summed ? undefined : unrecordedOf(t as unknown as RequestThread).find((u) => (mine.size ? mine.has(u.under) : u.under === POST) && flat(ownPart(u.text)) === flat(words));
  const timed = said.length || summed || bare ? [] : under.filter(({ r }) => r.at === p.at);
  const cut = timed.filter(({ r }) => within(r.text, words) || within(p.text!, ownPart(r.text)));
  // The card's own last word, which no reply says, is not the reply of its moment either where the server says it is read.
  const here = said.length ? said : cut.length || saysSummary(t, p.text) ? cut : timed;
  const same = here.length || bare ? here : of.filter(({ r }) => says(r) && (sameEnd(r.at, p.at) || (!mine.size && r === replyOfSummary(t))));
  // Words kept as text alone (thread-unrecorded.ts) that a later reply there says whole are that reply's: its status, and one press for both.
  const base = same.length || bare ? same : under.filter(({ r }) => r.at >= p.at && saidWhole(p.text!, r.text)).slice(0, 1);
  // Its copies under other questions, and one said before it, or with it, that its words hold whole: drawn nowhere else, so read with it (one that is has its own key: RequestCard.tsx askedOnce).
  const all = of.filter((x) => base.includes(x) || (base.some((y) => sameEnd(y.r.at, x.r.at) && !twoTurns(y.r, x.r)) && says(x.r) && !others(x.r)) || (mine.size > 0 && !others(x.r) && on(x) && x.r.at <= p.at && within(p.text!, ownPart(x.r.text))));
  const statusOf = (r: ThreadReply) => replyStatusOf(t as Parameters<typeof replyStatusOf>[0], readAs.get(r) ?? r, false);
  const unread = all.filter(({ r }) => statusOf(r) === 'read');
  // One no reply records (written before replies had ids) goes by what the server says of the message it is under, once that
  // is over. Never the question he is asked now, nor an answer he has not read. Whether he has is the thread's one word for it
  // (thread-view.ts exchangesOf `known`: its own mark, his Acknowledge of the card, what he wrote after it), not the mark on the
  // message alone (by the mark alone, one read by the others would stand whole with its date, no status and no key, and nothing would put it away).
  const old = base.length ? [] : (b.messages as ReadonlyArray<OrgThreadMessage & { readAt?: string }>).filter((m) => !!m.answer && flat(ownPart(m.answer.text)) === flat(words));
  const unrecorded = !base.length && !holders.some((m) => m.replies?.some((r) => r.kind === 'ask' && says(r) && asksNow(r, m.replies!, t)))
    && !old.some((m) => !exchangesOf(t).some((x) => x.known && x.messages.some((y) => y.id === m.id)));
  if (unrecorded && summed) {
    const summary = { id: SUMMARY, at: p.at };
    return { status: 'read', acks: [summary], own: summary };
  }
  // Words kept with no reply of their own: read or not as the thread knows it, and his press names the message they are kept on (thread-unrecorded.ts).
  if (bare && !base.length && (unrecorded || old.length)) {
    // A card he has just finished is held with its old marks (ack-stay-draw.ts): the served word of the box says his press.
    const own = { id: bare.under, at: bare.at }, read = bare.read || boxes?.[bare.under] === 'acknowledged', back = read ? putBackOf(t, bare.under) : undefined;
    return { status: read ? 'acknowledged' : 'read', acks: read ? [] : [own], own, ...(back ? { ended: back } : {}), ...(bare.read ? { passed: true as const } : {}), ...(bare.newer ? { later: true as const } : {}) };
  }
  const places = mine.size ? [...mine] : [POST], over = unrecorded && places.every((id) => boxes?.[id] === 'acknowledged');
  const status = unread.length ? 'read' : base[0] ? statusOf(base[0].r) : over ? 'acknowledged' as const : undefined;
  const name = ({ m, r }: (typeof of)[number]) => ({ id: replyIdOf(m, r), at: r.at, ...(m.req !== undefined && !isOpenerCopy(r) ? { words: r.text } : {}) });
  // Named by itself first, then by its copies.
  const own = base[0];
  const acks = [...unread.filter((x) => x === own), ...unread.filter((x) => x !== own)].map(name);
  const holds = unread.flatMap((x) => (x !== own && x.r.id ? [x.r.id] : []));
  const ends = status !== 'acknowledged' ? [] : base.length ? base.flatMap(({ r }) => (r.kind === 'ask' ? endedOf : putBackOf)(t, r.id ?? (isOpenerCopy(r) ? (t.opener as { id?: string } | undefined)?.id : undefined), r) ?? []) : places.flatMap((id) => putBackOf(t, id) ?? []);
  const ended = endSaid(ends);
  const replied = status === 'acknowledged' && base.length > 0 && base.every(({ r }) => r.acted?.how === 'reply' || r.acted?.how === 'reaction');
  const read = status === 'acknowledged' ? all.filter(({ r }) => r.kind !== 'ask' && !!r.acted && r.acted.how !== 'told' && r.acted.how !== 'done').map((x) => (x.m.req !== undefined && !isOpenerCopy(x.r) ? name(x).id : x.r.id)).filter((id) => id !== undefined) : [];
  return { ...(status ? { status } : {}), ...(read.length ? { unread: read } : {}), ...(ended ? { ended } : {}), ...(own?.r.kind === 'ask' ? { asks: questionNameOf(own.r), ...(own.r.ask ? { ask: own.r.ask } : {}) } : {}), acks, ...(holds.length ? { holds } : {}), ...(own ? { own: name(own) } : {}), ...(own?.r.id && own.r.kind !== 'ask' ? { reply: { id: own.r.id, at: own.r.at } } : {}), ...(replied ? { replied } : {}), ...(status === 'acknowledged' && own?.r.acted?.how === 'done' && (own.r.acted.in ?? '') > own.r.at ? { later: true as const } : {}), ...(status === 'acknowledged' && own && !hisOwnAct(own.r.acted?.how) && (p.none || own.r.stoodUnder) ? { untouched: true as const } : {}), ...(status === 'acknowledged' && !ended && (base.length > 0 ? base.every(({ r }) => r.acted?.how === 'told' || r.acted?.how === 'done') : old.length > 0 && !old.some((m) => m.readAt)) ? { passed: true as const } : {}), ...(unrecorded && !status ? { unkept: true as const } : {}) };
}
