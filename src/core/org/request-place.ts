/**
 * Which Request his message is in, and the one fact stored of it. A Request is one matter: his first words on it, and all he and the
 * agent say on it after. So a message no line says anything of is in the Request going on, and a line names one only for another matter
 * (request="new") or an older Request (request="#57"). One Request for each question would split one matter into many.
 *
 * Stored as `sameAs` on his message: the id of what heads its Request, his own first message there, the first post's, or the agent's
 * message that opened it. Nothing else moves: no number, word, time, reply or mark, so taking it off gives back what was there. It is
 * written once, at the end of the turn that read the message, and only on one that has no place yet: older messages stay where they are.
 */
import { FIRST_POST } from './request-groups.js';
import { withNumbers } from './request-by-id.js';
import { askedKey } from './request-titles.js';
import { postOf as post, requestsOn, type PlacedRequest } from './request-list.js';
import { Edit, type Msg } from './thread-requests-edit.js';
import { validReplies } from './thread-requests.js';
import { requestAt } from './thread-requests-said.js';
import { waitsOnceBack } from './unnamed-answer.js';
import type { CardTag } from '../../lib/card-tag.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';

export { requestsOn, type PlacedRequest } from './request-list.js';

/** When something was last said in `r`, by the time `by`. */
function lastSaid(t: OrgThread, r: PlacedRequest, by?: string): string {
  const ids = new Set(r.ids), its = [...(ids.has(FIRST_POST) ? validReplies(post(t)?.replies) : []), ...(t.messages as readonly Msg[]).flatMap((m) => (m.replies ?? []).filter((x) => (x.noAnswer ? ids.has(x.id ?? '') : ids.has(m.id))))];
  return [...t.messages.filter((m) => ids.has(m.id)).map((m) => m.at), ...its.flatMap((x) => (by === undefined || x.at <= by ? [x.at] : [])), ...(ids.has(FIRST_POST) ? [t.opener?.at ?? ''] : [])].reduce((a, b) => (b > a ? b : a), '');
}

/** The Request going on when his message `m` came (none: on `t` as it is): the one something was said in last. Pure. */
export function goingOn(t: OrgThread, m?: Pick<Msg, 'id' | 'at'>): PlacedRequest | undefined {
  const i = m ? t.messages.findIndex((x) => x.id === m.id) : -1;
  const then = i < 0 ? t : { ...t, messages: t.messages.slice(0, i) };
  // What was said since is of the turn that answers it: a late word on an older Request makes that no place of his new one.
  return requestsOn(then).map((r) => ({ r, at: lastSaid(then, r, m?.at) })).reduce<{ r: PlacedRequest; at: string } | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined)?.r;
}

/** The Request a line means by the number `n`: that of any message in it, his or the agent's. Pure. */
export function requestNamed(t: OrgThread, n: number): PlacedRequest | undefined {
  const all = requestsOn(t), key = requestAt(new Edit(t), n)?.key;
  const his = key && (t.messages as readonly Msg[]).find((m) => askedKey(m) === key);
  return (his && all.find((r) => r.ids.includes(his.id))) || all.find((r) => r.no === n) || (!key && post(t)?.n === n ? all.find((r) => r.post) : undefined);
}

/** His message has its place: he typed it in a box or took it apart himself, an agent titled or placed it, or it asks nothing. Pure. */
export const hasPlace = (m: Msg): boolean => !askedKey(m) || !!(m.sameAs || m.followsTo || m.asks || m.re || m.replyTo || m.onQuestion || m.apartFrom || (m as { asksNothing?: unknown }).asksNothing);

/** `t` with his message `id` in Request `to`; itself where it is there, or where he took it, or a line of its request number, out of that Request. Pure. */
export function withPlace(t: OrgThread, id: string, to: PlacedRequest): OrgThread {
  const e = new Edit(t), i = e.msgs.findIndex((m) => m.id === id), m = e.msgs[i], key = askedKey(m);
  if (!m || to.ids.includes(id) || e.msgs.some((x) => (x === m || (key && askedKey(x) === key)) && tookOut(x, to))) return t;
  return putAt(t, id, to.head);
}

/** He took `m` out of Request `to` himself (request-apart.ts): the one act of his that no later placing moves. Typing in a box is none. Pure. */
export const tookOut = (m: Msg, to: PlacedRequest): boolean => !!m.apartFrom && (m.apartFrom === to.head || to.ids.includes(m.apartFrom));

/** `t` with his message `id` pointing at `head`, at itself where it is to stand by itself. `again`: what it asks again, none: only the place is said. Pure. */
export function putAt(t: OrgThread, id: string, head: string, again: readonly string[] = []): OrgThread {
  const e = new Edit(t);
  e.setMessage(e.msgs.findIndex((m) => m.id === id), { sameAs: head, asksAgain: [...again] });
  return e.t;
}

/** His messages on a thread that this turn read. */
export type HisInTurn = (t: OrgThread) => readonly ThreadMessage[];

/**
 * `t` with each of `his`, the messages of the turn with no place yet, in one Request: with `opens` (a line said request="new") the one
 * that line titled, with `joins` the one a line put the newest in, which hold those sent with it, with `along` the one he came back to; else the one going on. Pure.
 */
export function withHisPlaces(t: OrgThread, { opens, joins, along }: { opens?: boolean; joins?: boolean; along?: number }, his: readonly ThreadMessage[]): OrgThread {
  const ids = new Set(his.map((m) => m.id)), mine = (t.messages as readonly Msg[]).filter((m) => ids.has(m.id));
  if (!mine.length) return t;
  const to = (opens ? requestsOn(t).find((r) => mine.some((m) => m.asks && r.ids.includes(m.id))) : undefined)
    ?? (joins && mine.at(-1)!.sameAs ? requestsOn(t).find((r) => r.ids.includes(mine.at(-1)!.id)) : undefined)
    ?? (along === undefined ? undefined : requestNamed(t, along)) ?? goingOn(t, mine[0]);
  return to ? mine.reduce((now, m) => (hasPlace(m) ? now : withPlace(now, m.id, to)), t) : t;
}

/**
 * How a line that says request="#57" is read (CardTag `viaRequest`): its words stand in #57's Request and answer #57 alone, as continues="#57", also
 * where he wrote something new in the turn. That one waits until words name it: taken for answered it would never be looked at again, and the words were
 * not where he looks for them. Where no other line takes it and nothing in #57's Request waited, he came back to that matter: it goes in that Request
 * (`alongTo`), else it is in the one going on when he wrote it (goingOn). `lines`: every line of the turn. Pure.
 */
export function requestLines(file: Pick<ThreadsFile, 'threads'>, lines: readonly CardTag[], his: HisInTurn): (c: CardTag) => CardTag {
  // A message named by its id is known by its number, whichever of the turn's readers brings the line.
  const numbered = (c: CardTag, on: string): CardTag => withNumbers(file.threads.find((t) => t.id === on), c);
  const all = lines.filter((c) => !c.merge).flatMap((c) => { const on = threadIdNow(file, c.thread), now = numbered(c, on); return [...(now.also ?? []), now].map((x) => ({ x, on })); }), along = new Map<string, number>();
  for (const on of new Set(all.filter(({ x }) => x.viaRequest).map((l) => l.on))) {
    const t = file.threads.find((y) => y.id === on), mine = t ? his(t) as readonly Msg[] : [], newest = mine.at(-1);
    if (!t || !newest || hasPlace(newest)) continue;
    const e = new Edit(t), keys = new Set(mine.map((m) => askedKey(m))), its = all.filter((l) => l.on === on).map((l) => l.x);
    const named = (c: CardTag): number[] => [...(c.continues ?? []), ...(c.replaces ? [c.replaces.req] : [])];
    const fresh = (no: number): boolean => { const key = requestAt(e, no)?.key; return !!key && keys.has(key); };
    const takes = (c: CardTag): boolean => (named(c).length || c.byId ? named(c).some(fresh) : true);
    // Words that answer the new one and an older one at once: one matter, the older one's.
    const both = its.find((c) => c.viaRequest && c.continues?.some(fresh) && !c.continues.every(fresh)), older = both?.continues!.filter((no) => !fresh(no)).at(-1);
    if (older !== undefined && requestNamed(t, older)) { along.set(on, older); continue; }
    const no = its.some(takes) ? undefined : its.filter((c) => c.viaRequest).at(-1)?.continues?.at(-1), r = no === undefined ? undefined : requestNamed(t, no);
    if (r && !waitsOnceBack(t as never, r.ids.filter((id) => !mine.some((m) => m.id === id))).length) along.set(on, no!);
  }
  const read = (c: CardTag, on: string): CardTag => {
    const { viaRequest, ...line } = c.viaRequest ? numbered(c, on) : c, no = along.get(on);
    if (line.also) line.also = line.also.map((x) => read(x, on));
    // A title beside two numbers is that of the older one's Request, which holds both.
    return viaRequest && no !== undefined && line.continues?.includes(no) ? { ...line, ...(typeof line.request === 'number' ? { request: no } : {}), alongTo: no } : line;
  };
  return (c) => read(c, threadIdNow(file, c.thread));
}

/** His messages on `t` that are in no titled Request, oldest first: those the agent has written something after, for the rest are of the turn that answers them. Pure. */
export function looseOn(t: OrgThread): Msg[] {
  const held = new Set(requestsOn(t).flatMap((r) => r.ids)), all = [t.opener as { replies?: unknown } | undefined, ...t.messages as readonly Msg[]];
  const wrote = all.flatMap((h) => validReplies(h?.replies)).filter((r) => (r as { by?: string }).by !== 'human').reduce((a, r) => (r.at > a ? r.at : a), (t.messages as readonly Msg[]).reduce((a, m) => (m.answer && m.answer.at > a ? m.answer.at : a), t.reply_by === 'human' ? '' : t.replyAt ?? ''));
  return (t.messages as readonly Msg[]).filter((m) => askedKey(m) && !held.has(m.id) && !(m as { asksNothing?: unknown }).asksNothing && !(m as ThreadMessage).delivery?.withdrawn && m.at < wrote);
}

/** At most this many of the other Requests a note names; the rest are in thread_get. */
export const OTHERS_MAX = 5;
/** What the note on his message `m` says of the Requests of `t`: the one it is taken for (`now`; none: the thread has none), and the others by what was said last, those with a number to name them by. */
export interface RequestNote { now?: { no?: number; title: string }; others: Array<{ no: number; title: string }>; more: number; /** His older messages there in no Request. */ loose?: Array<{ id: string; no?: number; text: string }> }
export function requestNote(t: OrgThread, m: Msg): RequestNote {
  const all = requestsOn(t), now = (hasPlace(m) && all.find((r) => r.ids.includes(m.id))) || goingOn(t, m);
  const called = (r: PlacedRequest): string => r.title ?? t.title;
  const others = all.filter((r) => r.head !== now?.head && r.no !== undefined).map((r) => ({ no: r.no!, title: called(r), at: lastSaid(t, r) })).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const loose = looseOn(t).filter((x) => x.id !== m.id).map((x) => ({ id: x.id, ...(x.req !== undefined && !x.reqNode ? { no: x.req } : {}), text: x.text }));
  return { ...(loose.length ? { loose } : {}), ...(now ? { now: { ...(now.no === undefined ? {} : { no: now.no }), title: called(now) } } : {}), others: others.slice(0, OTHERS_MAX).map(({ no, title }) => ({ no, title })), more: Math.max(0, others.length - OTHERS_MAX) };
}
