/**
 * A thread's Requests and which boxes of its card make each one (experiment threads_request_response;
 * 2026-12-23, the user, of the design page: "build it like this page"). A Request is one question of his: its
 * title (`asks`), each time he asked it in his own words, and under each the Response of that time. With no title on any
 * message of it, it is none (2026-12-25, the user: "why request has no title etc?"): words of his, drawn in the same
 * format with no number. A title that comes later changes the head line alone: the group, its key and its place are the same.
 *
 * Everything here is read, for the drawing alone: the stored requests (thread-requests.ts requestsOf), the
 * agent's word that two of them are one question (core/org/same-question.ts headsOf) or that one builds on
 * another (`followsTo`). A status, a count of what he has read and his Acknowledge go by the boxes, as before.
 * A message that is no question (his "ok, thanks", a choice he made) heads no Request and keeps its own box.
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { headsOf } from '../../../../src/core/org/same-question';
import { asksAnswer } from '../../../../src/core/org/thread-answer-facts';
import { isTold, sayingNow, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { entriesOf } from './request-view-model';
import { splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { tldrSaid } from './thread-tldr';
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
  /** The Request it builds on. */
  follows?: { id: string; n: number };
}

/** The Request of each message of his that asks, by message id (`n` 0: its words have no title, so they are none yet). Pure. */
export function requestHeads(t: OrgThread): ReadonlyMap<string, RequestHead> {
  const msgs = t.messages as readonly Msg[];
  const heads = headsOf(msgs as unknown as Parameters<typeof headsOf>[0]);
  // A message is in one request: one with no number yet is read beside its neighbours, which may have theirs.
  const stored = new Set<string>();
  const asked = entriesOf(t).map((e) => e.r.messageIds.filter((id) => !stored.has(id) && !!stored.add(id))).filter((ids) => ids.length > 0);
  // Words of his on their way are in no stored request yet: each is one of its own.
  const all = [...asked, ...msgs.filter((m) => !stored.has(m.id) && !m.reactsTo).map((m) => [m.id])];
  const byId = new Map(msgs.map((m) => [m.id, m]));
  const place = new Map(msgs.map((m, i) => [m.id, i]));
  const groups = new Map<string, { ids: string[]; times: number }>();
  // He often says one thing in a few lines before anything comes back. Lines with no reply of their own, which no agent made
  // a Request of, are in the one after them: two of them on one card had two heads (2026-12-24, the user: "why 2 request").
  all.sort((a, b) => place.get(a[0]!)! - place.get(b[0]!)!);
  // An answer an older server filed on it is its own, unless the one after it holds the same.
  const its = (m: Msg, after: readonly string[]): boolean => !!m.answer?.text?.trim() && !after.some((id) => byId.get(id)?.answer?.text === m.answer!.text);
  const loose = (ids: readonly string[], after: readonly string[]): boolean => !heads.has(ids[0]!) && ids.every((id) => { const m = byId.get(id)!; return !m.asks && !m.sameAs && !m.followsTo && !m.apartFrom && !its(m, after) && !(m.replies ?? []).some((r) => r.text.trim() || r.ask?.trim()); });
  // Never into words he typed in another box, a question's or the first post's or the summary's: they are that one's.
  const elsewhere = (ids: readonly string[], after: readonly string[]): boolean => after.some((id) => { const { re } = byId.get(id) as Msg & { re?: string }; return !!re && !ids.includes(re); });
  const into = new Map<string, string>();
  for (let i = all.length - 2; i >= 0; i--) if (!elsewhere(all[i]!, all[i + 1]!) && loose(all[i]!, all[i + 1]!)) { const next = all[i + 1]![0]!; into.set(all[i]![0]!, into.get(next) ?? heads.get(next) ?? next); }
  for (const ids of all) {
    const own = into.get(ids[0]!);
    if (own) { (groups.get(own) ?? groups.set(own, { ids: [], times: 0 }).get(own)!).ids.push(...ids); continue; }
    const head = heads.get(ids[0]!) ?? ids[0]!;
    const g = groups.get(head) ?? groups.set(head, { ids: [], times: 0 }).get(head)!;
    g.ids.push(...ids);
    g.times++;
  }
  const out = new Map<string, RequestHead>();
  const inOrder = [...groups.values()].map((g) => ({ ...g, ids: g.ids.sort((a, b) => place.get(a)! - place.get(b)!) })).sort((a, b) => place.get(a.ids[0]!)! - place.get(b.ids[0]!)!);
  let n = 0;
  inOrder.forEach(({ ids, times }) => {
    const named = ids.map((id) => byId.get(id)!).find((m) => m.asks?.trim());
    const title = named?.asks!.trim(), about = named?.asksAbout?.trim();
    const h: RequestHead = { id: ids[0]!, n: title ? ++n : 0, times, ...(title ? { title } : {}), ...(title && about && !tldrSaid(about, title) ? { about } : {}) };
    for (const id of ids) out.set(id, h);
  });
  for (const h of new Set(out.values())) {
    const on = msgs.filter((m) => m.followsTo && out.get(m.id) === h).map((m) => out.get(m.followsTo!)).find((x) => !!x && x !== h);
    if (on?.n && h.n) h.follows = { id: on.id, n: on.n };
  }
  return out;
}

/** What its head line says under its plain line: how often he asked, or that this one asks an earlier one again. Pure. */
export function askedWord(h: RequestHead, firstHere: boolean): string | null {
  if (h.times < 2) return null;
  if (!firstHere) return 'Asked again';
  return h.times === 2 ? 'Asked twice' : `Asked ${h.times} times`;
}

/** The Request a box belongs to: its first message's; none for a box of the node's words, a decision's, or words that ask nothing. */
export const headOfBox = (heads: ReadonlyMap<string, RequestHead> | null, b: { messages: ReadonlyArray<{ id: string }> }): RequestHead | undefined => heads?.get(b.messages[0]?.id ?? '');

/**
 * The head of a box that is in no Request, drawn as one all the same (2026-12-25, the user: "even if it does not belong to
 * any request, it should be the same format"): what the agent wrote on its own, or words of his that ask nothing. Pure.
 */
export const looseHead = (b: { key: string }): RequestHead => ({ id: b.key, n: 0, times: 1 });

/** The run a box stands in before the card says otherwise (drawn-open.ts): its Request's, a decision's box always its own, never by the name of the Request it was asked in, which other boxes stand in. */
export const runOfBox = (heads: ReadonlyMap<string, RequestHead> | null, b: { key: string; kind: string; messages: ReadonlyArray<{ id: string }> }): string => (b.kind === 'decision' ? `decision ${b.key}` : headOfBox(heads, b)?.id ?? b.key);

/** A card's line of boxes as runs: the boxes of one Request together, where the first of them stands. Pure. */
export function runsOf<X extends { b: { key: string } }>(line: readonly X[], run: (b: X['b']) => string): X[][] {
  const at = new Map<string, X[]>();
  for (const x of line) { const k = run(x.b); const r = at.get(k); if (r) r.push(x); else at.set(k, [x]); }
  return [...at.values()];
}

/** When a run stands on the card's time line: its question's asking, else when its words came. Pure. */
export function runAt<X extends { b: { kind?: string; at: string; asked?: string; messages: ReadonlyArray<{ at: string }> } }>(run: readonly X[]): string {
  const { b } = run[0]!;
  return b.kind === 'decision' ? b.at : b.messages[0]?.at ?? b.asked ?? b.at;
}

/**
 * A card's runs in the order they read, "Request 1" before "Request 2": a Request by when it was first asked, words of the
 * node and a decision by when they came. By the answer's time (the boxes' own order) an older question answered late stood under a newer
 * one, and moved as its answer came; neither of these times ever changes. Pure.
 */
export function inAskedOrder<X extends { b: { kind?: string; at: string; asked?: string; messages: ReadonlyArray<{ at: string }> } }>(runs: readonly X[][]): X[][] {
  return runs.map((run, i) => ({ run, i, at: runAt(run) })).sort((a, b) => a.at.localeCompare(b.at) || a.i - b.i).map((x) => x.run);
}

/**
 * Words of the node without the older ones a write kept at their end ("Earlier: ..."): the card draws the two apart, so
 * the stored whole matched neither and was drawn beside them (2026-12-24, QA on his threads: 24). Pure.
 */
export const ownPart = (text: string): string => splitEarlier(text).head || text.trim();

/** The node's words stored under a message of his, the last said; none for holding words. `apart`: without the older ones it carries (a card drawn as Requests says those of their own). */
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
 * An answered box of several of his messages, cut after each one but the last that has an answer of its own on the
 * thread. The box drew the newest answer alone, and the ones before it stood nowhere (2026-12-24, QA on his threads:
 * 68 of 673). Such a part has no words here, and withUpdatesUnder and withStoredReplies give it its own; one he has not
 * acted on, in a box he has not read, has them at once and stays in view: it asks to be read and that box's Acknowledge
 * reads it (`readBy`), as it does on the server. Messages with no answer of their own stay with the next one that has:
 * he often writes two in a row, and one turn answers both. Two Requests are never on one card (2026-12-24, the user: "it
 * should also be separated"): words said while at work are an answer of its own here, and a box is cut wherever the next
 * message is another Request, answered or not. Pure.
 */
export function withOwnAnswers(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, stored: Stored = storedOwn(!!boxes.decision)): CardBoxes<OrgThreadMessage> {
  const heads = requestHeads(t);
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
 * News kept under a question that has its answer, said on that question's card and not beside it as an "Update" of no Request
 * (2026-12-24, QA on his threads: his newest question's newest reply stood alone, for the message's one place for an answer
 * still held the older one). Its words come from the thread's store (request-more-answers.ts); here its box goes, and its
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
  // One he has not read comes into view, though its question was behind Load earlier: the newest one's Acknowledge reads it, so he sees it first.
  const unseen = new Set(boxes.earlier.flatMap((b) => (inPlace.get(b) ?? []).filter((x) => x.unread)));
  return { ...boxes, open: [...put(boxes.open), ...unseen], earlier: [...put(boxes.earlier).filter((b) => !unseen.has(b)), ...read] };
}

/**
 * The read boxes with the Response each of his messages got (2026-12-23, the user's card: three of his messages opened
 * from Load earlier, none with what was answered). An answer the thread stores only as a reply under his message is that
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
