/**
 * A thread's Requests and which boxes of its card make each one (experiment threads_request_response).
 * A Request is one question of the user: its title (`asks`), each time it was asked in the user's own words, and under
 * each the Response of that time. With no title on any message of it, it is no Request: the user's words, drawn in the same
 * format with no number. A title that comes later changes the head line alone: the group, its key and its place are the same.
 *
 * Everything here is read, for the drawing alone: which messages are one Request (core/org/request-groups.ts, which
 * every write of a title asks too, with what each is called), or that one builds on another (`followsTo`). A status, a count of what the user has read and the Acknowledge go by the boxes.
 * A message that is no question heads no Request: an answer to a decision is in the one that asked it, his act on an answer (`reactsTo`) keeps its own box.
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { drawnRequests, FIRST_POST } from '../../../../src/core/org/request-groups';
import { asksAnswer } from '../../../../src/core/org/thread-answer-facts';
import { cardSays } from '../../../../src/core/org/thread-said';
import { isTold, sayingNow, type RequestThread, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { answersIn } from './decision-answer';
import { asFiled } from './request-view-model';
import { holdersOf, wordsHome, type Holds } from './request-words-home';
import { splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { reactsTo?: unknown; replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;

/** One Request of a thread. */
export interface RequestHead {
  /** The first message that asked it. */
  id: string;
  /** Its place among his Requests on this thread, by when each was first asked: what "Request 2" says. 0: no Request, for no agent has given it a title, or in none (looseHead). */
  n: number;
  /** What he wants, in the agent's few words: what makes it a Request. */
  title?: string;
  /** What he wants and why, in one line; none where it only says the title again. */
  about?: string;
  /** How many times he asked it. */
  times: number;
  /** The thread's first post's: called what the card is called, so it has no `title` here and no line says that name twice. */
  first?: true;
  /** The Request it builds on. */
  follows?: { id: string; n: number };
}

/** The Request of each message of his that asks, by message id (`n` 0: its words have no title, so they are none yet), and of each reply of one an agent opened: the grouping as the store and the phone have it. Pure. */
export function requestHeads(t: OrgThread): ReadonlyMap<string, RequestHead> {
  const msgs = t.messages as readonly Msg[];
  const out = new Map<string, RequestHead>();
  for (const { ids, ...rest } of drawnRequests(t as unknown as RequestThread, asFiled(t) as unknown as RequestThread)) {
    const h: RequestHead = { id: ids[0]!, ...rest };
    for (const id of ids) out.set(id, h);
    if (h.first && saidOnPost(t)) out.set(SUMMARY, h);
  }
  for (const h of new Set(out.values())) {
    const on = msgs.filter((m) => m.followsTo && out.get(m.id) === h).map((m) => out.get(m.followsTo!)).find((x) => !!x && x !== h);
    if (on?.n && h.n) h.follows = { id: on.id, n: on.n };
  }
  return out;
}

/**
 * The same as a card draws them: words with no title are in the one they stand in (request-words-home.ts), so `n` 0 is left only where the thread
 * has none. Those with nothing stored under them are in the Request of the question they ended (decision-answer.ts answersIn). A message of his and
 * what is stored under it are in ONE Request, decided here once for both: taken to the older question they ended, his words were put away with it
 * and the answer to them stood alone in another. Every drawing of a card, its items in Time and its
 * chat card asks this one, of a decision and of an answer alike: read apart, a question and the answer beside it stood in two Requests. Pure.
 */
export function cardHeads(t: OrgThread): ReadonlyMap<string, RequestHead> {
  const heads = storedHeads(t), out = new Map(heads);
  const ended = new Map([...answersIn(t)].flatMap(([r, his]) => { const under = holdersOf(t).find((m) => m.replies?.includes(r))?.id; return his.flatMap((m) => (under && under !== m.id ? [[m.id, under] as const] : [])); }));
  for (const m of t.messages as readonly Msg[]) {
    if (heads.get(m.id)?.n !== 0) continue;
    const at = m.replies?.length ? undefined : out.get(ended.get(m.id) ?? ''), h = at?.n ? at : wordsHome(t, heads, m as Holds);
    if (h) out.set(m.id, h);
  }
  return out;
}

const STORED = new WeakMap<OrgThread, ReadonlyMap<string, RequestHead>>();
/** requestHeads, worked out once for a thread as it is. */
function storedHeads(t: OrgThread): ReadonlyMap<string, RequestHead> {
  let heads = STORED.get(t);
  if (!heads) STORED.set(t, heads = requestHeads(t));
  return heads;
}

/**
 * Words of his that are drawn in a Request and are none of it as they are stored (request-words-home.ts): they keep the number they were filed with.
 * What he writes from that Request's own Reply is of the Request, never of them: named by them, it was filed as a second question of theirs, and the
 * answer to it ended both. His answer to a decision (`answersIn`) is of the Request that asked. Pure.
 */
export const onlyDrawnIn = (t: OrgThread, b: { messages: ReadonlyArray<{ id: string }> }, answers: (id: string) => boolean): boolean =>
  b.messages.length > 0 && !b.messages.some((m) => !!storedHeads(t).get(m.id)?.n || answers(m.id));

/** The card's own words, as their box is keyed. */
const SUMMARY = 'description';
/** The card's own words are kept under its first post, or no message of his is there to hold them. */
function saidOnPost(t: OrgThread): boolean {
  const own = cardSays(t)?.text.trim();
  if (!own) return false;
  // The first letter first: the whole of every long answer is read for each card a list draws.
  const says = (m: { replies?: ThreadReply[] } | undefined): boolean => !!m?.replies?.some((r) => { const text = r.text.trim(); return text === own || (text[0] === own[0] && flat(text) === flat(own)); });
  return (!t.messages.length || (says(t.opener as { replies?: ThreadReply[] } | undefined) && !(t.messages as readonly Msg[]).some(says)));
}

/** The Request a box belongs to: the one it was put in (`card`), else its first message's; the first post's for that post and what is kept under it; none for other words of the node's, a decision (light-request.ts homeOf), or words that ask nothing. */
export function headOfBox(heads: ReadonlyMap<string, RequestHead> | null, b: { key?: string; kind?: string; card?: string; messages: ReadonlyArray<{ id: string }> }): RequestHead | undefined {
  if (!heads) return undefined;
  if (b.card !== undefined) return heads.get(b.card);
  const his = b.messages[0];
  if (his || b.kind === 'decision') return his && heads.get(his.id);
  const h = heads.get(b.key ?? '');
  return h?.first && h;
}

/**
 * The head of a box that is in no Request (`n` 0): a plain message by its time, with no name and no frame. What the agent wrote with nothing
 * to say a home of it (request-home.ts), or words of his no agent has titled. Pure.
 */
export const looseHead = (b: { key: string }): RequestHead => ({ id: b.key, n: 0, times: 1 });

/** The run a box stands in before the card says otherwise (drawn-open.ts): its Request's, a decision's box always its own, never by the name of the Request it was asked in, which other boxes stand in; the box of the user's answer to a decision that question's (decision-answer.ts). `home`: the Request a decision is drawn in, on the lighter card (light-request.ts). */
export const runOfBox = (heads: ReadonlyMap<string, RequestHead> | null, b: { key: string; kind: string; card?: string; messages: ReadonlyArray<{ id: string }> }, home?: string): string => (b.kind === 'decision' ? home ?? `decision ${b.key}` : b.card ?? headOfBox(heads, b)?.id ?? b.key);

/**
 * A card's line of boxes as runs: the boxes of one Request together, where the first of them stands. A run is named and placed by its first
 * box, so that is one of the Request's own: his answer to a decision there may have opened another, and Request 1 stood as "Request 3"
 * after Request 2 (2026-12-29). Pure.
 */
export function runsOf<X extends { b: { key: string; card?: string } }>(line: readonly X[], run: (b: X['b']) => string): X[][] {
  const at = new Map<string, X[]>();
  for (const x of line) { const k = run(x.b); const r = at.get(k); if (r) r.push(x); else at.set(k, [x]); }
  return [...at.values()].map((run) => { const own = run.findIndex((x) => !x.b.card); return own > 0 ? [run[own]!, ...run.filter((_, i) => i !== own)] : run; });
}

/**
 * The runs of one Request, each by the key of the first of them: put together by an agent while the card is drawn, two boxes said the
 * same number, one over the other (2026-12-29). `of`: the boxes that name a run; one of decisions alone is named by its key. Pure.
 */
export function sameRequests(heads: ReadonlyMap<string, RequestHead>, runs: ReadonlyArray<{ key: string; of: ReadonlyArray<Parameters<typeof headOfBox>[1]> }>): ReadonlyMap<string, string> {
  const first = new Map<string, string>(), out = new Map<string, string>();
  for (const { key, of } of runs) {
    const h = of.map((b) => headOfBox(heads, b)).find(Boolean) ?? (of.length && of.every((b) => !b.messages.length || b.kind === 'decision') ? heads.get(key) : undefined);
    if (!h?.n) continue;
    const had = first.get(h.id);
    if (had === undefined) first.set(h.id, key); else out.set(key, had);
  }
  return out;
}

type Placed = { b: { kind?: string; card?: string; at: string; asked?: string; messages: ReadonlyArray<{ at: string }> } };
const earliest = (all: readonly string[]): string => all.reduce((a, b) => (b < a ? b : a));
/**
 * When a run stands on the card's time line: its question's asking, else when its words came; his answer to a decision there (`card`), or a
 * decision, said before that, when that was. Pure.
 */
const runAt = (run: readonly Placed[]): string => {
  const said = (b: Placed['b']): string => b.messages[0]?.at ?? b.asked ?? b.at, first = run.find(({ b }) => b.kind !== 'decision');
  return earliest(run.flatMap((x) => (x.b.kind === 'decision' ? [x.b.at] : x === first || x.b.card ? [said(x.b)] : [])));
};
/** The same on the lighter card: the earliest of its messages, whatever box each is in now. By its first box, a Request changed places with another as a press filed its boxes in another order. Pure. */
const firstWordsAt = (run: readonly Placed[]): string =>
  earliest(run.flatMap(({ b }) => (b.kind === 'decision' ? [b.at] : b.messages.length ? b.messages.map((m) => m.at) : [b.asked ?? b.at])));
/** When Request `h` was first asked: where a run stands whose every box was put in it (`card`), for those came later than it. Pure. */
export const askedFirst = (t: OrgThread, h: RequestHead | undefined): string | undefined => (h?.n ? (h.first ? t.opener?.at : (t.messages.find((m) => m.id === h.id) ?? holdersOf(t).flatMap((m) => m.replies ?? []).find((r) => r.id === h.id))?.at) : undefined);

/**
 * A card's runs in the order they read, "Request 1" before "Request 2": a Request by when it was first asked, words of the
 * node and a decision by when they came. By the answer's time (the boxes' own order) an older question answered late stood under a newer
 * one, and moved as its answer came; neither of these times ever changes. Older words with no title (`guest`, onlyDrawnIn) only stand in the run
 * and place none that has a box of its own: a title that came for a question between the two put that Request 1 under Request 2. `light`: on the lighter card. Pure.
 */
export function inAskedOrder<X extends Placed>(runs: readonly X[][], asked: (run: readonly X[]) => string | undefined = () => undefined, guest: (b: X['b']) => boolean = () => false, light = false): X[][] {
  const at = (run: readonly X[]): string => { const own = run.filter((x) => !guest(x.b)), said = (light ? firstWordsAt : runAt)(own.some((x) => x.b.kind !== 'decision' && !x.b.card) ? own : run), first = asked(run); return first && first < said ? first : said; };
  return runs.map((run, i) => ({ run, i, at: at(run) })).sort((a, b) => a.at.localeCompare(b.at) || a.i - b.i).map((x) => x.run);
}

/**
 * Words of the node without the older ones a write kept at their end ("Earlier: ..."): the card draws the two apart, so
 * the stored whole would match neither and be drawn a second time beside them. Pure.
 */
export const ownPart = (text: string): string => splitEarlier(text).head || text.trim();

/** The node's words stored under a message of the user, the last said; none for holding words. `apart`: without the older ones it carries (a card drawn as Requests says those of their own). */
function storedUnder(m: Msg, apart = false): ThreadReply | undefined {
  const r = (m.replies ?? []).filter((r) => !isTold(r) && (r.text.trim() || r.ask?.trim())).sort((a, b) => a.at.localeCompare(b.at)).pop();
  return r && apart ? { ...r, text: ownPart(r.text) } : r;
}

/** What reads a message's own answer; `atWork`: words said while at work, the only ones it has. */
type Stored = (m: Msg) => (ThreadReply & { atWork?: true }) | undefined;

/** Those words, never a decision he has not made (`deciding`), which is a box of its own; one he made is what was said then. */
export const storedOwn = (deciding: boolean, apart = true): Stored => (m) => storedUnder(deciding ? { ...m, replies: (m.replies ?? []).filter((r) => r.kind !== 'ask' || (apart && !!r.acted)) } : m, apart);

/** The same where each question is an item of its own: holding words too when nothing else was said. */
export const storedAlone = (deciding: boolean, apart = false): Stored => (m) => storedOwn(deciding, apart)(m)
  ?? storedOwn(deciding, apart)({ ...m, replies: (m.replies ?? []).map((r) => (isTold(r) ? { ...sayingNow(r, { kind: 'answer' }), atWork: true as const } : r)) });

/** The message of his the node's words `u` are stored under, and those words whole: the reply written at their time, else the last that says the same. An earlier note keeps the head of a long one (core/org/reply-earlier-of.ts earlierLines). */
function askedFor(u: Box, messages: readonly Msg[], apart: boolean): { id: string; at: string; text: string; kind: ThreadReply['kind']; told: boolean; acted: boolean } | undefined {
  const words = flat(u.text ?? '');
  const head = u.kind === 'update' && words.endsWith('\u2026') ? words.slice(0, -1).trimEnd() : '';
  const all = messages.flatMap((m) => (m.replies ?? []).map((r) => ({ id: m.id, at: r.at, text: apart ? ownPart(r.text) : r.text, kind: r.kind, told: isTold(r), acted: !!r.acted }))).sort((a, b) => a.at.localeCompare(b.at));
  const same = all.filter((x) => flat(x.text) === words);
  // One reply kept under two of his messages is the later one's, as everywhere (request-one-answer.ts).
  return same.filter((x) => x.at === u.at).pop() ?? same.pop() ?? (head ? all.filter((x) => flat(x.text).startsWith(head)).pop() : undefined);
}

/**
 * An answered box of several user messages, cut after each one but the last that has an answer of its own on the
 * thread. An uncut box draws the newest answer alone, and the ones before it would stand nowhere.
 * Such a part has no words here, and withUpdatesUnder and withStoredReplies give it its own; one not yet
 * acted on, in an unread box, has them at once and stays in view: it asks to be read and that box's Acknowledge
 * reads it (`readBy`), as it does on the server. Messages with no answer of their own stay with the next one that has:
 * two messages can be sent in a row, and one turn answers both. Two Requests are never on one card, so each keeps its own
 * head and Response: words said while at work are an answer of its own here, and a box is cut wherever the next
 * message is another Request, answered or not. Pure.
 */
export function withOwnAnswers(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, stored: Stored = storedOwn(!!boxes.decision), heads: ReadonlyMap<string, RequestHead> = cardHeads(t)): CardBoxes<OrgThreadMessage> {
  const atWork = storedAlone(!!boxes.decision, true);
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const updates = new Set([...boxes.open, ...boxes.earlier].filter((b) => b.kind === 'update').map((b) => flat(b.text ?? '')));
  const cut = (b: Box): Box[] => {
    if (b.messages.length < 2 || b.part || b.kind === 'decision') return [b];
    const bare = !(b.text?.trim() || b.live);
    const its = flat(ownPart(b.text ?? ''));
    const out: Box[] = [];
    let from = 0;
    b.messages.slice(0, -1).forEach((m, i) => {
      const has = byId.get(m.id);
      const next = heads.get(b.messages[i + 1]!.id)?.id !== heads.get(m.id)?.id;
      // A box that waits is cut between Requests alone: withUpdatesUnder gives each part its reply.
      if (bare && !next) return;
      const own = has && (stored(has) ?? atWork(has));
      const text = own && (own.text.trim() || own.ask!.trim());
      const says = !!text && flat(text) !== its;
      if (!says && !next) return;
      const messages = b.messages.slice(from, i + 1);
      const asked = messages[0]!.at;
      const part = { key: from ? messages[0]!.id : b.key, ackId: m.id, messages, asked, ack: null };
      if (bare) out.push({ ...b, ...part, at: asked, ...(own?.atWork ? { kind: 'holding', text, at: own.at, filed: 'work' } : {}), ...(b.exchange ? { exchange: { ...b.exchange, messages } } : {}) });
      // While the box is still at work on what he asked, so is this part.
      else if (!says) out.push({ ...part, kind: 'waiting', at: asked, ...(b.live || (b.kind === 'holding' && b.waits !== false) ? {} : { waits: false as const }) });
      else if (own!.atWork) out.push({ ...part, kind: 'answer', text, at: own!.at, waits: false, filed: 'work' });
      else out.push(b.ack && !b.live && !own!.acted && !updates.has(flat(text))
        ? { ...part, kind: 'answer', text, at: own!.at, unread: true, readBy: b.ack, filed: 'reply' }
        : { ...part, kind: 'waiting', at: asked, waits: false });
      from = i + 1;
    });
    if (!from) return [b];
    const messages = b.messages.slice(from);
    return [...out, { ...b, key: messages[0]!.id, messages, asked: messages[0]!.at, ...(b.exchange ? { exchange: { ...b.exchange, messages } } : {}) }];
  };
  const [open, earlier] = [boxes.open.flatMap(cut), boxes.earlier.flatMap(cut)];
  return open.length === boxes.open.length && earlier.length === boxes.earlier.length ? boxes : { ...boxes, open, earlier };
}

/**
 * Each question with what the node answered it on the thread, as one box. His messages with no answer of their
 * own are one box on the card however many they are, and its update stands beside them; for a view whose every
 * box stands alone (the Time view: 2026-12-24, a question read "WIP" under the update that answered it) that
 * box is cut after each message a reply is stored under, whether the card still draws that reply or a newer one
 * took its place, so a question is the same item from the moment he asks it:
 *
 *   its reply is a box of the card      one box with its words, time and Acknowledge, where the update stood
 *   its reply is no box any more        read: among the earlier ones, its words from withStoredReplies; holding
 *                                       words alone answer nothing, so it stands where the card has it
 *   what he said after the last reply   waits, in a box of its own; words that ask nothing are read, as on the card
 *
 * `stored`: which of its replies answers a question (storedAlone; on the card, storedOwn, where holding words leave it as it is, and
 * so does an update that is only them, or an open decision's words). `requests`: a summary a newer one replaced before he acted on
 * it stays in view, asks to be read, and is read by the newest one's Acknowledge (`readBy`), as on the server.
 * An update under a question that has its answer is more news: a box of its own, and on a card drawn as Requests one more
 * thing said on that question's (`news`: withNewsOn; the Time view, which draws each at its own time, keeps the box). A decision he has not made yet is its own box, never the answer of the question it is stored under. Pure.
 */
export function withUpdatesUnder(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, opts: { stored?: Stored; requests?: boolean; news?: boolean } = {}): CardBoxes<OrgThreadMessage> {
  const out = updatesAsAnswers(withTimes(boxes, t), t, opts);
  return opts.news ? withNewsOn(out, t) : out;
}

/**
 * An earlier note says no time of its own: the words are the reply that wrote them, so its time is theirs. Without it, the
 * answer that was newest until a question came next stood first in its Request, with no time (2026-12-25, QA). Pure.
 */
function withTimes(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const timed = (b: Box): Box => {
    const at = b.kind === 'update' && !b.at && b.text?.trim() ? askedFor(b, t.messages as readonly Msg[], true)?.at : undefined;
    return at ? { ...b, at } : b;
  };
  return [...boxes.open, ...boxes.earlier].some((b) => timed(b) !== b) ? { ...boxes, open: boxes.open.map(timed), earlier: boxes.earlier.map(timed) } : boxes;
}

/**
 * News kept under a question that has its answer, said on that question's card and not beside it in a box of its own.
 * Its words come from the thread's store (request-more-answers.ts); here its box goes, and its
 * Acknowledge goes to the question's, which comes into view with it. Pure.
 */
function withNewsOn(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): CardBoxes<OrgThreadMessage> {
  const all = [...boxes.open, ...boxes.earlier];
  const gone = new Set<Box>();
  const now = new Map<Box, Box>();
  for (const u of all) {
    if (u.kind !== 'update' || u.messages.length || u.live || !u.text?.trim()) continue;
    const on = askedFor(u, t.messages as readonly Msg[], true);
    const q = on && on.kind !== 'ask' ? all.find((b) => b.kind !== 'decision' && !b.live && !b.part && !!b.text?.trim() && b.messages.some((m) => m.id === on.id)) : undefined;
    if (!q) continue;
    gone.add(u);
    const was = now.get(q) ?? q;
    if (u.ack) now.set(q, was.ack ? { ...was, also: [...(was.also ?? []), u.ack] } : { ...was, ack: u.ack, ackId: u.ackId, unread: true as const });
  }
  if (!gone.size) return boxes;
  const nowOf = (b: Box): Box => now.get(b) ?? b;
  const back = boxes.earlier.filter((b) => !b.ack && !!now.get(b)?.ack);
  const open = boxes.open.filter((b) => !gone.has(b)).map(nowOf);
  for (const b of back) { const i = open.findIndex((x) => (x.asked ?? x.at) > (b.asked ?? b.at)); open.splice(i < 0 ? open.length : i, 0, nowOf(b)); }
  return { ...boxes, open, earlier: boxes.earlier.filter((b) => !gone.has(b) && !back.includes(b)).map(nowOf) };
}

function updatesAsAnswers(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, { stored: own, requests }: { stored?: Stored; requests?: boolean }): CardBoxes<OrgThreadMessage> {
  const stored = own ?? storedAlone(!!boxes.decision, requests);
  const newest = requests ? boxes.open.find((b) => b.kind === 'update' && !!b.ack)?.ack : undefined;
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const all = [...boxes.open, ...boxes.earlier];
  const bare = (b: Box): boolean => b.messages.length > 0 && b.kind !== 'decision' && !b.text?.trim() && !b.live;
  // The updates by the message each is stored under; of two under one, the newer.
  const under = new Map<string, { u: Box; text: string }>();
  for (const u of all) {
    const on = u.kind === 'update' && u.text?.trim() ? askedFor(u, t.messages as readonly Msg[], !!requests) : undefined;
    if (on && own && (on.told || (on.kind === 'ask' && boxes.decision && !on.acted))) continue;
    if (on && (under.get(on.id)?.u.at ?? '') <= u.at) under.set(on.id, { u, text: on.text });
  }
  const replyOf = (m: OrgThreadMessage): ReturnType<Stored> => { const x = byId.get(m.id); return x && stored(x); };
  const joined = new Map<Box, Box>();
  const inPlace = new Map<Box, Box[]>();
  const read: Box[] = [];
  // His question as answered by those very words: one box, which asks to be read while the update does.
  for (const q of requests ? all.filter((b) => b.kind === 'answer' && !b.ack && !b.live && !b.part && b.messages.length > 0) : []) {
    const on = q.messages.map((m) => under.get(m.id)).find((x) => x && !joined.has(x.u) && flat(x.text) === flat(ownPart(q.text ?? '')));
    if (!on) continue;
    // The older words it carries stand in a box of their own, or stay with it. Its time stays the answer's.
    const { note } = splitEarlier(q.text ?? '');
    const text = note && !all.some((b) => b !== q && !!b.text && saysNote(b.text, note)) ? q.text! : on.text;
    joined.set(on.u, { ...q, ackId: on.u.ackId, ack: on.u.ack, text, fromUpdate: true, ...(on.u.unread ? { unread: true as const } : {}) });
    inPlace.set(q, []);
  }
  for (const q of all.filter(bare)) {
    const ends = q.messages.flatMap((m, i) => (under.has(m.id) || replyOf(m) ? [i + 1] : []));
    if (!ends.length) continue;
    let from = 0;
    // The first part keeps the question's key, and each other the key it had while it waited.
    const part = (to: number): Box => {
      const messages = q.messages.slice(from, to);
      const key = from ? messages[0]!.id : q.key;
      from = to;
      return { ...q, key, ackId: messages[messages.length - 1]!.id, messages, at: messages[0]!.at, asked: messages[0]!.at, ...(q.exchange ? { exchange: { ...q.exchange, messages } } : {}) };
    };
    const here: Box[] = [];
    for (const end of ends) {
      const last = q.messages[end - 1]!;
      const on = under.get(last.id);
      const p = part(end);
      if (on) joined.set(on.u, { ...on.u, key: p.key, kind: 'answer', fromUpdate: true, messages: p.messages, asked: p.asked, text: on.text });
      else {
        const r = replyOf(last)!;
        const unread = newest && !r.acted && r.from === 'summary' && r.at <= newest.at;
        if (unread) here.push({ ...p, kind: 'answer', text: r.text.trim() || r.ask!.trim(), at: r.at, ack: null, unread: true, readBy: newest, filed: r.atWork ? 'work' : 'reply' });
        else (isTold(r) ? here : read).push(p);
      }
    }
    if (from < q.messages.length) { const rest = part(q.messages.length); (rest.messages.some(asksAnswer) ? here : read).push(rest); }
    inPlace.set(q, here);
  }
  if (!inPlace.size) return boxes;
  const put = (list: readonly Box[]): Box[] => list.flatMap((b) => inPlace.get(b) ?? [joined.get(b) ?? b]);
  // An unread one comes into view, though its question was behind Load earlier: the newest one's Acknowledge reads it, so it must be seen first.
  const unseen = new Set(boxes.earlier.flatMap((b) => (inPlace.get(b) ?? []).filter((x) => x.unread)));
  return { ...boxes, open: [...put(boxes.open), ...unseen], earlier: [...put(boxes.earlier).filter((b) => !unseen.has(b)), ...read] };
}

/**
 * The read boxes with the Response each user message got, so that a message opened from Load earlier shows what was
 * answered. An answer the thread stores only as a reply under a user message is that
 * message's Response, and the read update that says the same words is not drawn a second time. `stored`: which of its replies that is (storedAlone, where each is an item of its own). Pure.
 */
export function withStoredReplies(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, stored: Stored = storedUnder): CardBoxes<OrgThreadMessage> {
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const said = new Set<string>();
  const filled = boxes.earlier.map((b): Box => {
    if (b.text?.trim() || !b.messages.length || b.live) return b;
    const r = [...b.messages].reverse().map((m) => byId.get(m.id)).map((m) => m && stored(m)).find(Boolean);
    if (!r) return b;
    const text = r.text.trim() || r.ask!.trim();
    said.add(flat(text));
    return { ...b, kind: 'answer', text, at: r.at, filed: r.atWork ? 'work' : 'reply' };
  });
  if (!said.size) return boxes;
  return { ...boxes, earlier: filled.filter((b) => !(b.kind === 'update' && !b.ack && !b.unread && !!b.text && said.has(flat(b.text)))) };
}
