/**
 * Two Requests of the user that are one question, made one: each pair named one by one, by the ids of a message of each (step
 * `one_request` of thread-one-shape-run.ts). A follow-up line on a question can be stored as a second Request, by an older rule
 * or by an agent, and then the same matter shows twice.
 *
 * It writes what an agent's same="#57" writes (request-words-write.ts askedAgainWith): one pointer, on the message the Request
 * of `join` stands on, at the one the Request of `keep` stands on. So every message keeps its number, words, time, replies and
 * read marks, a number somebody quoted still finds its message, and what is written to either number next is in the one Request.
 * Its title is that of `keep`, or the one the item gives; the title `join` had stays on its message unseen, and in the dry run's
 * file (`withTitles`). A question of the two that waited may have its answer in the other: that is told by id (`waits_no_more`),
 * and is the one thing that may count otherwise. Pure.
 *
 * Refused, and named with why: one that is on the thread as no message of the user or not at all, one in no numbered Request, two
 * of one Request already, two the user took apart (`apart`: a manual split stands over a list), a `keep` with no title and none
 * given, two whose messages would not stand in the order they were sent (`out_of_order`), and a pair that would change how any
 * message of the node reads, or their order, another Request, or which other question waits. Numbers of two nodes are no reason:
 * the pointer names a message, never a number.
 */
import { asksLine } from '../../lib/card-said-places.js';
import { askedAgainWith } from './request-words-write.js';
import { namedAs, requestGroups, type RequestGroup } from './request-groups.js';
import { askedKey, titleRequest } from './request-titles.js';
import { headsOf } from './same-question.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import type { RequestThread } from './thread-requests.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { waitsOn } from './thread-merged-back.js';
import { isRaw, movedAs, repliesIn, same, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import type { OrgThread } from './threads-model.js';

/** `keep`, `join`: any message of the user in each Request. `titles`: what the two were called, kept beside the copies. */
export interface JoinItem { thread: string; keep: string; join: string; title?: string; titles?: { keep?: string; join?: string } }
export const NOT_JOINED = ['not_found', 'not_his', 'no_number', 'same_request', 'apart', 'no_title', 'out_of_order', 'would_change_more'] as const;
type Why = (typeof NOT_JOINED)[number];
/** `into`, `from`: the numbers the two Requests stand on. `messages`: how many of the user's are in the one now. */
export interface OneJoined { keep: string; join: string; into: number; from: number; messages: number }
export interface RequestsJoined { made: Raw; done: OneJoined[]; /** The user's messages that waited for an answer and do not. */ waits_no_more: string[]; refused: Array<{ keep: string; join: string; why: Why }> }

export function joinRequests(kept: Raw, items: ReadonlyArray<Omit<JoinItem, 'thread'>>, read: ReadBy, now: number): RequestsJoined {
  const out: RequestsJoined = { made: kept, done: [], waits_no_more: [], refused: [] };
  for (const { keep, join, title } of items) {
    const one = asOne(out.made, keep, join, title, read, now);
    if (typeof one === 'string') { out.refused.push({ keep, join, why: one }); continue; }
    out.made = one.made; out.done.push(one.done); out.waits_no_more.push(...one.waitsNoMore);
  }
  return out;
}

const groupsOf = (t: OrgThread): RequestGroup[] => requestGroups(t as unknown as RequestThread);
const byIdOf = (t: OrgThread): Map<string, Msg> => new Map((t.messages as Msg[]).map((m) => [m.id, m]));

function asOne(t: Raw, keep: string, join: string, title: string | undefined, read: ReadBy, now: number): { made: Raw; done: OneJoined; waitsNoMore: string[] } | Why {
  const was = read(t);
  if (!was) return 'would_change_more';
  const byId = byIdOf(was), groups = groupsOf(was);
  for (const id of [keep, join]) if (!byId.has(id)) return notHis(t, id) ? 'not_his' : 'not_found';
  const [into, from] = [keep, join].map((id) => groups.find((g) => g.ids.includes(id)));
  if (!into || !from) return 'no_number';
  if (into === from) return 'same_request';
  const [head, late] = [into, from].map((g) => byId.get(g.head)!) as [Msg, Msg];
  if (!askedKey(head) || !askedKey(late)) return 'no_number';
  // Also once it was put with another since: a manual split stands whatever the order of the list.
  const tookOut = (a: RequestGroup, b: RequestGroup): boolean => a.ids.some((id) => { const m = byId.get(id)!; return !!m.apartFrom && b.ids.includes(m.apartFrom); });
  if (tookOut(from, into) || tookOut(into, from)) return 'apart';
  const named = namedAs(into, byId), called = title === undefined ? named.title : asksLine(title);
  if (!called) return 'no_title';

  const e = new Edit(askedAgainWith(was, head.id, late.id)), one = groupsOf(e.t).find((g) => g.head === head.id);
  if (!one) return 'would_change_more';
  // `join` may be the older one, or `keep` be titled on a later line: the one Request says what `keep` said.
  const isCalled = namedAs(one, byIdOf(e.t));
  if (isCalled.title !== called || isCalled.about !== named.about) titleRequest(e, one, { title: called, about: named.about ?? '' });
  const made = movedAs(t, was as unknown as Raw, e.t as unknown as Raw), is = read(made);
  if (!is) return 'would_change_more';
  if (one.ids.some((id, i) => i > 0 && byId.get(id)!.at < byId.get(one.ids[i - 1]!)!.at)) return 'out_of_order';
  const [waited, waits] = [waitsOn(t, read), waitsOn(made, read)], waitsNoMore = [...waited].filter((id) => !waits.has(id)).map(String);
  if (!same(apartFrom(t), apartFrom(made)) || !same(readsAs(was, now), readsAs(is, now)) || !same(asOneOf(groups, into, from, was), drawn(groupsOf(is), is, one.head))
    || [...waits].some((id) => !waited.has(id)) || waitsNoMore.some((id) => !one.ids.includes(id))) return 'would_change_more';
  return { made, waitsNoMore, done: { keep, join, into: head.req!, from: late.req!, messages: one.ids.length } };
}

/** The thread's first post, or a message of the node. */
function notHis(t: Raw, id: string): boolean {
  let hit = false;
  withHeads(t, (h) => { hit ||= (h === t.opener && h.id === id) || repliesIn(h).some((r) => r.id === id); return h; });
  return hit;
}

/** All of the stored thread but what says which of the user's messages are one Request, and what it is called. */
const apartFrom = (t: Raw): Raw => withHeads(t, ({ sameAs: _s, asksAgain: _a, asks: _t, asksAbout: _d, ...h }) => h);
/** How each message of the node reads, a decision's included, in the order they stand. */
const readsAs = (t: OrgThread, now: number): unknown => statusItemsOf(t as unknown as Status5Thread).filter((x) => x.item.author === 'node').map((x) => [x.key ?? x.boxes?.at(-1), messageStatus(x.item, now)]);
/** Every Request with its messages and what it is called; `head`: the one whose title was just written. */
const drawn = (groups: readonly RequestGroup[], t: OrgThread, head: string): unknown[] => { const byId = byIdOf(t); return groups.map((g) => [[...g.ids].sort(), g.head === head ? null : namedAs(g, byId)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))); };
/** The Requests as they were, those two one. */
const asOneOf = (groups: readonly RequestGroup[], into: RequestGroup, from: RequestGroup, t: OrgThread): unknown[] => drawn(groups.flatMap((g) => (g === from ? [] : g === into ? [{ ...g, ids: [...g.ids, ...from.ids] }] : [g])), t, into.head);

/** The item with what its two Requests are called now, for the file the dry run keeps: the answer holds no word of a thread. */
export function withTitles(t: Raw, x: JoinItem): JoinItem {
  try {
    const groups = groupsOf(t as unknown as OrgThread), byId = byIdOf(t as unknown as OrgThread);
    const [keep, join] = [x.keep, x.join].map((id) => { const g = groups.find((y) => y.ids.includes(id)); return g && namedAs(g, byId).title; });
    return { ...x, titles: { ...(keep ? { keep } : {}), ...(join ? { join } : {}) } };
  } catch { return x; } // A thread no reader takes: the step refuses it.
}

/**
 * `back`, the thread with the two taken apart again, where the user or the node wrote on the one Request meanwhile: a message that came
 * since and points into the Request of `join` points at the one of `keep`, the Request that was on screen (as request-apart.ts
 * leaves one joined through another). One that has the very number of `join` stays with it: a number is one Request. `now`: the
 * thread before it was taken back; `was`, `made`: before the step and after. Pure.
 */
export function newStayKept(back: Raw, now: Raw, was: Raw, made: Raw): Raw {
  const his = (x: Raw): Msg[] => (Array.isArray(x.messages) ? x.messages.filter(isRaw) as unknown as Msg[] : []), by = (x: Raw) => new Map(his(x).map((m) => [m.id, m]));
  const [before, then, is] = [by(was), by(now), by(back)], heads = headsOf(his(was)), first = (m: Msg | undefined): string | undefined => m && (heads.get(m.id) ?? his(was).find((x) => askedKey(x) === askedKey(m))?.id);
  // Only the pointers this step put there, that stood until now and went; of two pairs in a row, to the one kept last.
  const went = new Map(his(made).filter(({ id, sameAs: to }) => !!to && before.has(id) && before.get(id)!.sameAs !== to && then.get(id)?.sameAs === to && is.get(id)?.sameAs !== to).map((m) => [m.id, m.sameAs!]));
  return withHeads(back, (h) => {
    let to = h === back.opener || before.has(String(h.id)) ? undefined : first(before.get(String(h.sameAs)));
    if (to === undefined || !went.has(to)) return h;
    // No circle: each pointed from the head of one Request at another's.
    while (went.has(to)) to = first(before.get(went.get(to)!)) ?? went.get(to)!;
    return { ...h, sameAs: to };
  });
}
