/**
 * The Requests of a card, each a short record of its own, and `in` on every message: the id of the one Request it is in.
 *
 * A record says what the Request is called, where the agent said it stands (`said`), and the last message of his there the agent had before
 * it when it said so (`sawTo`): a message he sent later is one it has not seen, whatever it says. An id, never a time, for he writes while a
 * turn runs.
 *
 * recordsNow reads them off a card stored before there were any: the Requests are those the card draws (request-groups.ts). A question of his
 * that waits by the rules of then, with no words of the agent after it in its Request, still waits; any other the agent has seen, so nothing
 * old begins to wait. Pure.
 */
import { drawnRequests, FIRST_POST } from './request-groups.js';
import { isTold, validReplies, type ThreadReply } from './thread-requests.js';
import { unreadByNode } from './thread-requests-edit.js';
import { nodeStands, pickedOf, unansweredOf, withOthers, type Status5Thread } from './thread-status5.js';
import { snoozedNow } from './thread-view.js';
import type { OrgThread } from './thread-types.js';

/** `id`: that of its first message, his or the agent's, kept when another comes before it. `with`: the tasks it went to, whose result has not come. */
export interface RequestRecord { id: string; n: number; title?: string; about?: string; said: 'wip' | 'done' | 'snoozed'; sawTo?: string; with?: string[] }
/** The same with its messages, in order: his, and the agent's. */
export interface RequestRead extends RequestRecord { his: string[]; replies: string[] }
export interface Records { requests: RequestRead[]; /** Which Request each message is in, his and the agent's. */ in: ReadonlyMap<string, string>; /** Messages in none. */ none: string[] }

type His = { id: string; at: string; arrivedAt?: string; replies?: unknown; answer?: { handedTo?: readonly string[] } };

export function recordsNow(t: Status5Thread, now: number): Records {
  const msgs = t.messages as unknown as readonly His[], post = t.opener as { id?: string; replies?: unknown } | undefined;
  const drawn = drawnRequests(t as never), home = new Map<string, number>(), at = new Map<string, number>();
  drawn.forEach((r, i) => { for (const id of r.ids) home.set(id, i); });
  const requests = drawn.map((r): RequestRead => ({ id: r.ids[0] === FIRST_POST ? post?.id ?? FIRST_POST : r.ids[0]!, n: r.n, ...(r.title ? { title: r.title } : {}), ...(r.about ? { about: r.about } : {}), his: [], replies: [], said: 'done' }));
  const none: string[] = [], words = requests.map((): ThreadReply[] => []);
  msgs.forEach((m) => { const i = home.get(m.id); if (i === undefined) none.push(m.id); else { requests[i]!.his.push(m.id); at.set(m.id, i); } });
  const put = (r: ThreadReply, under: number | undefined): void => {
    // The first post's copy is the post, and one that opened a Request is that Request's first.
    const i = (r.id ? home.get(r.id) : undefined) ?? under, id = r.id ?? r.name;
    if (i === undefined) { none.push(id); return; }
    requests[i]!.replies.push(id); words[i]!.push(r); if (r.id) at.set(r.id, i);
  };
  for (const r of validReplies(post?.replies)) put(r, home.get(FIRST_POST));
  for (const m of msgs) for (const r of validReplies(m.replies)) put(r, home.get(m.id));
  const waits = new Set(t.closed ? [] : [...unansweredOf(t), ...pickedOf(t)]), out = new Set(withOthers(t)), byId = new Map(msgs.map((m) => [m.id, m]));
  // A card its agent put aside, with what he asked there: the agent has it, and it is put aside, not at work.
  const aside = t.state === 'pending' && nodeStands(t, {}) === 'wait';
  requests.forEach((q, i) => {
    const after = (id: string): boolean => { const m = byId.get(id)!, came = m.arrivedAt && m.arrivedAt > m.at ? m.arrivedAt : m.at; return words[i]!.some((r) => !isTold(r) && r.by !== 'human' && r.at > came); };
    const open = q.his.findIndex((id) => waits.has(id) && !after(id)), saw = open < 0 || aside ? q.his.at(-1) : q.his[open - 1], to = [...new Set(q.his.filter((id) => out.has(id)).flatMap((id) => byId.get(id)?.answer?.handedTo ?? []))];
    if (saw !== undefined) q.sawTo = saw;
    if (open >= 0) q.said = aside ? 'snoozed' : 'wip';
    if (to.length) q.with = to;
  });
  if (!t.closed && snoozedNow(t as never, now)) for (const q of requests) q.said = 'snoozed';
  return { requests, in: new Map([...at].map(([id, i]) => [id, requests[i]!.id])), none };
}

/** A write as the records take it. `moves`: it only moves things, or is a press of his, so nobody said anything. `line`: its card line for this card, with the numbers it named. `earlier`: the records of the task's cards before it, by id. */
export interface RecordsWrite { was?: OrgThread; at: string; moves: boolean; line?: { reqs?: readonly number[] } | null; earlier: ReadonlyMap<string, RequestRecord> }

type Msg = OrgThread['messages'][number] & { in?: string; req?: number };
const repliesOf = (h: object | undefined): Array<ThreadReply & { in?: string }> => validReplies((h as { replies?: unknown } | undefined)?.replies);

/**
 * `t` with its Requests kept as records and `in` on each message, as the write `w` leaves them.
 *   - A record goes on under its id while a message that was in it is in the Request, on this card or on the one it came from.
 *   - Where the agent wrote, the Requests it is about stand as the card does by its word: those its line names and those its words went
 *     into, else the one going on (that of his newest message it had). `sawTo` is then his newest message there that has reached the agent.
 *   - What he writes changes nothing the agent said: his message is newer than `sawTo`, and that is all.
 * The same object where nothing changes. Pure.
 */
export function withRecords(t: OrgThread, w: RecordsWrite): OrgThread {
  if (t.movedTo || t.mergedInto) return t;
  const nowMs = Date.parse(w.at), { requests, in: place } = recordsNow(t as unknown as Status5Thread, nowMs), msgs = t.messages as Msg[];
  const byId = new Map(msgs.map((m) => [m.id, m])), inWas = new Map([...msgs, ...[t.opener, ...msgs].flatMap(repliesOf)].flatMap((x) => (x.id && x.in ? [[x.id, x.in] as const] : [])));
  const had = new Set((w.was ? [w.was.opener, ...w.was.messages] : []).flatMap((h) => [h?.id, ...repliesOf(h).map((r) => r.id)])), isNew = (id: string): boolean => !had.has(id);
  const reached = (id: string): boolean => !unreadByNode(byId.get(id)!), words = new Set([t.opener, ...msgs].flatMap(repliesOf).flatMap((r) => (r.id && r.by !== 'human' && isNew(r.id) ? [r.id] : [])));
  const about = w.moves ? [] : requests.filter((q) => q.his.some((id) => w.line?.reqs?.includes(byId.get(id)!.req ?? 0)) || q.replies.some((id) => words.has(id)));
  if (!w.moves && !about.length && t.by !== 'human' && (w.line || w.was?.state !== t.state)) {
    const last = msgs.filter((m) => !unreadByNode(m)).at(-1)?.id, going = requests.find((q) => last !== undefined && q.his.includes(last)) ?? requests.at(-1);
    if (going) about.push(going);
  }
  const stands: RequestRecord['said'] = snoozedNow(t as never, nowMs) ? 'snoozed' : t.state === 'answered' || t.state === 'needs' ? 'done' : 'wip';
  const given = new Map<string, string>(), taken = new Set<string>();
  const kept = requests.map((q): RequestRecord => {
    const { his, replies, said, sawTo, ...rest } = q, before = [...his, ...replies].flatMap((id) => w.earlier.get(inWas.get(id) ?? '') ?? []).find((r) => !taken.has(r.id));
    const id = before?.id ?? q.id, asked = his.length > 0 && his.every(isNew) && !before;
    taken.add(id); given.set(q.id, id);
    const is = about.includes(q) ? { said: stands, sawTo: his.filter(reached).at(-1) } : before ? { said: before.said, sawTo: before.sawTo && his.includes(before.sawTo) ? before.sawTo : undefined } : asked && !w.moves ? { said: 'done' as const, sawTo: undefined } : { said, sawTo };
    return { ...rest, id, said: is.said, ...(is.sawTo ? { sawTo: is.sawTo } : {}) };
  });
  const inOf = (id: string | undefined): string | undefined => given.get(place.get(id ?? '') ?? '');
  const put = <T extends { id?: string; in?: string }>(x: T): T => { const to = inOf(x.id); if (x.in === to) return x; const { in: _in, ...r } = x; return (to ? { ...r, in: to } : r) as T; };
  const headed = <T extends object>(h: T): T => { const all = (h as { replies?: ThreadReply[] }).replies, next = all?.map(put); return next?.some((r, i) => r !== all![i]) ? { ...h, replies: next } : h; };
  const messages = msgs.map((m) => put(headed(m))), opener = t.opener && headed(t.opener), same = JSON.stringify(kept) === JSON.stringify(t.reqs ?? []);
  if (same && opener === t.opener && messages.every((m, i) => m === msgs[i])) return t;
  const { reqs: _reqs, ...rest } = t;
  return { ...rest, messages, ...(opener ? { opener } : {}), ...(kept.length ? { reqs: kept } : {}) } as OrgThread;
}

/** Every record of `threads`, by id: what a write reads a Request by that came from another card of the task. */
export const recordsOf = (threads: readonly OrgThread[]): Map<string, RequestRecord> => new Map(threads.flatMap((t) => (Array.isArray(t.reqs) ? t.reqs : [])).map((r) => [r.id, r]));
