/**
 * The Requests of a card, each a short record of its own, and `in` on every message: the id of the one Request it is in.
 *
 * A record says what the Request is called, where the agent said it stands (`said`), and the last message of his there the agent had before
 * it when it said so (`sawTo`): a message he sent later is one it has not seen, whatever it says. An id, never a time, for he writes while a
 * turn runs.
 *
 * recordsNow reads them off a card stored before there were any: the Requests are those the card draws (request-groups.ts). A question of his
 * that waits by the rules of then, with no words of the agent after it in its Request, still waits; any other the agent has seen, so nothing
 * old begins to wait. One whose result is still to come (it went to a task, or got holding words) is at work, whatever was said since. His pick
 * is in the Request of the decision it answered, and words of his no Request was drawn for are in the one that went on then. On a card two were
 * merged into, words that only stand beside a Request of the other card are in one of their own (byCard). Pure.
 */
import { drawnRequests, FIRST_POST, newestRequestAt, type DrawnRequest } from './request-groups.js';
import { isTold, validReplies, type ThreadReply } from './thread-requests.js';
import { unreadByNode } from './thread-requests-edit.js';
import { nodeStands, pickedOf, unansweredOf, withOthers, type Status5Thread } from './thread-status5.js';
import { markedAnswer } from './thread-said.js';
import { inOneRead, snoozedNow } from './thread-view.js';
import type { OrgThread, RequestRecord } from './thread-types.js';

export type { RequestRecord };
/** The same with its messages, in order: his, and the agent's. */
export interface RequestRead extends RequestRecord { his: string[]; replies: string[]; /** Of `his`, those the agent gave holding words or handed on, whose result has not come. */ held?: string[] }
export interface Records { requests: RequestRead[]; /** Which Request each message is in, his and the agent's. */ in: ReadonlyMap<string, string>; /** Messages in none. */ none: string[] }

type His = { id: string; at: string; arrivedAt?: string; replies?: unknown; req?: number; reqNode?: string; re?: string; answers?: { ask_id: string }; onQuestion?: { askId?: string; under?: string }; reactsTo?: { req: number; reqNode?: string }; answer?: { interim?: boolean; handedTo?: readonly string[]; handedSettledAt?: string; text?: string }; mergedFrom?: string; asks?: string; asksAbout?: string; sameAs?: string; followsTo?: string; apartFrom?: unknown; replyTo?: unknown };

/** Where a message of his is that the card draws in no Request: with the decision it answered, else with what it acted on, else in the Request that went on as he wrote. */
function placeLess(m: His, msgs: readonly His[], post: { req?: number; reqNode?: string; replies?: unknown } | undefined, home: ReadonlyMap<string, number>, t: Status5Thread): number | undefined {
  const heads = [...(post ? [{ ...post, id: FIRST_POST }] : []), ...msgs], ask = m.onQuestion?.askId ?? m.answers?.ask_id, on = m.reactsTo;
  const asked = heads.find((h) => ask !== undefined && validReplies(h.replies).some((r) => r.askId === ask)), acted = heads.find((h) => !!on && h.id !== m.id && h.req === on.req && h.reqNode === on.reqNode);
  for (const id of [asked?.id, m.onQuestion?.under, m.re, acted?.id]) { const i = id === undefined ? undefined : home.get(id); if (i !== undefined) return i; }
  const then = newestRequestAt(t as never, m.at, (id) => { const i = id === m.id ? undefined : home.get(id); return i === undefined ? undefined : 1; });
  return then === undefined ? undefined : home.get(then);
}

/**
 * A Request the card draws, by the card each message was written on. Two merged cards drawn as one Request are one matter, and stay one:
 * only where two sides or more had a titled Request of their own (a message of that side, of that Request number, with a title) is it
 * one Request per titled side. A side with no title goes with the titled one it is drawn beside, the nearest before it, else the first.
 * Of one card, or with at most one titled side, it is as drawn (2026-12-31, the lead: same matter, one Request). Pure.
 */
export function byCard(r: DrawnRequest, byId: ReadonlyMap<string, His>, msgs: readonly His[]): DrawnRequest[] {
  const its = r.ids.flatMap((id) => byId.get(id) ?? []);
  if (new Set(its.map((m) => m.mergedFrom)).size < 2) return [r];
  const titleOf = (m: His): His | undefined => msgs.find((x) => x.mergedFrom === m.mergedFrom && x.req !== undefined && x.req === m.req && x.reqNode === m.reqNode && !!x.asks?.trim());
  const titled = new Map<string | undefined, His>();
  for (const m of its) { const t = titleOf(m); if (t && !titled.has(m.mergedFrom)) titled.set(m.mergedFrom, t); }
  if (titled.size < 2) return [r];
  const first = its.find((m) => titled.has(m.mergedFrom))!.mergedFrom, of = new Map<string, string | undefined>();
  let last: string | undefined;
  for (const m of its) { if (titled.has(m.mergedFrom)) last = m.mergedFrom; of.set(m.id, titled.has(m.mergedFrom) ? m.mergedFrom : last ?? first); }
  const sides = [...new Set(r.ids.flatMap((id) => (of.has(id) ? [of.get(id)] : [])))], home = of.get(r.ids[0]!) ?? first;
  return sides.map((side): DrawnRequest => {
    const ids = r.ids.filter((id) => (of.has(id) ? of.get(id) : home) === side);
    if (side === home) return { ...r, ids };
    const t = titled.get(side)!;
    return { ids, times: 1, n: 0, title: t.asks!.trim(), ...(t.asksAbout?.trim() ? { about: t.asksAbout.trim() } : {}) };
  });
}

/** The Requests of `t` as the card draws them, but for those of two merged cards that only stand side by side (byCard). */
export function requestsApart(t: Status5Thread): DrawnRequest[] {
  const byId = new Map((t.messages as unknown as readonly His[]).map((m) => [m.id, m]));
  return drawnRequests(t as never).flatMap((r) => byCard(r, byId, t.messages as unknown as readonly His[]));
}

/** A card its agent put aside with no time: it has what he asked there, and is not at work on it. */
const putAside = (t: Status5Thread): boolean => t.state === 'pending' && nodeStands(t, {}) === 'wait';

export function recordsNow(t: Status5Thread, now: number): Records {
  const msgs = t.messages as unknown as readonly His[], post = t.opener as { id?: string; replies?: unknown } | undefined;
  const byId = new Map(msgs.map((m) => [m.id, m])), drawn = requestsApart(t), home = new Map<string, number>(), at = new Map<string, number>();
  drawn.forEach((r, i) => { for (const id of r.ids) home.set(id, i); });
  const drawnIn = new Map(home);
  const requests = drawn.map((r): RequestRead => ({ id: r.ids[0] === FIRST_POST ? post?.id ?? FIRST_POST : r.ids[0]!, n: r.n, ...(r.title ? { title: r.title } : {}), ...(r.about ? { about: r.about } : {}), his: [], replies: [], said: 'done' }));
  const none: string[] = [], words = requests.map((): ThreadReply[] => []);
  for (const m of msgs) if (!home.has(m.id)) { const i = placeLess(m, msgs, post as never, drawnIn, t); if (i !== undefined) home.set(m.id, i); }
  msgs.forEach((m) => { const i = home.get(m.id); if (i === undefined) none.push(m.id); else { requests[i]!.his.push(m.id); at.set(m.id, i); } });
  const put = (r: ThreadReply, under: number | undefined): void => {
    // The first post's copy is the post, and one that opened a Request is that Request's first.
    const i = (r.id ? home.get(r.id) : undefined) ?? under, id = r.id ?? r.name;
    if (i === undefined) { none.push(id); return; }
    requests[i]!.replies.push(id); words[i]!.push(r); if (r.id) at.set(r.id, i);
  };
  for (const r of validReplies(post?.replies)) put(r, home.get(FIRST_POST));
  for (const m of msgs) for (const r of validReplies(m.replies)) put(r, home.get(m.id));
  // A pick on a card that is over was taken up. What waits in no Request a card draws wakes none now.
  const waits = new Set(t.closed ? [] : [...unansweredOf(t), ...(t.state === 'answered' || nodeStands(t, {}) === 'done' ? [] : pickedOf(t))]), out = new Set(withOthers(t));
  const aside = putAside(t);
  requests.forEach((q, i) => {
    const since = (at: string): boolean => words[i]!.some((r) => !isTold(r) && r.by !== 'human' && !r.noAnswer && r.at > at);
    const after = (id: string): boolean => { const m = byId.get(id)!; return since(m.arrivedAt && m.arrivedAt > m.at ? m.arrivedAt : m.at); };
    // Its result is still to come: what was said since is not that.
    const held = q.his.filter((id) => { const a = byId.get(id)?.answer; return waits.has(id) && a?.interim === true && !(a.handedSettledAt && since(a.handedSettledAt)); });
    const open = q.his.findIndex((id) => waits.has(id) && drawnIn.has(id) && !after(id)), saw = open < 0 || aside ? q.his.at(-1) : q.his[open - 1], to = [...new Set(q.his.filter((id) => out.has(id)).flatMap((id) => byId.get(id)?.answer?.handedTo ?? []))];
    if (saw !== undefined) q.sawTo = saw;
    if (held.length) q.held = held;
    if (open >= 0 || held.length) q.said = aside ? 'snoozed' : 'wip';
    if (to.length) q.with = to;
  });
  // Put aside with nothing of his waiting there: that is said of the Request that went on last.
  if (aside && requests.length && !requests.some((q) => q.said !== 'done')) requests.at(-1)!.said = 'snoozed';
  if (!t.closed && snoozedNow(t as never, now)) for (const q of requests) q.said = 'snoozed';
  return { requests, in: new Map([...at].map(([id, i]) => [id, requests[i]!.id])), none };
}

/** A write as the records take it. `moves`: it only moves things, or is a press of his, so nobody said anything. `line`: its card line for this card, with the numbers it named. `turnEnd`: when the turn whose end writes this ended. `earlier`: the records of the task's cards before it, by id. `seen`: the agent had this message of his before it (seenIn). `goesOn`: which card a record goes on at (recordsGoOn). */
export interface RecordsWrite { was?: OrgThread; at: string; moves: boolean; line?: { reqs?: readonly number[]; kind?: string; done?: true } | null; turnEnd?: string; earlier: ReadonlyMap<string, RequestRecord>; seen: (id: string) => boolean; goesOn?: ReadonlyMap<string, string> }

type Msg = OrgThread['messages'][number] & { in?: string; req?: number };
const repliesOf = (h: object | undefined): Array<ThreadReply & { in?: string }> => validReplies((h as { replies?: unknown } | undefined)?.replies);

/**
 * `t` with its Requests kept as records and `in` on each message, as the write `w` leaves them.
 *   - A record goes on under its id while a message that was in it is in the Request: the card's own first, else the one of the card it came
 *     from. Where a Request was split over two cards, each part keeps what was said and one of them the id (recordsGoOn).
 *   - Where the agent wrote, the Requests it is about stand as the card does by its word: those its line names and those its words went
 *     into, else the one going on (that of his newest message it had). `sawTo` is then his newest message there that has reached the agent.
 *   - An agent that closes the card is done with every Request on it.
 *   - Words that hand his message on, or hold it, leave its Request at work until the result comes, unless a line of the agent said done after it.
 *   - What he writes changes nothing the agent said: his message is newer than `sawTo`, and that is all.
 * The same object where nothing changes. Pure.
 */
export function withRecords(t: OrgThread, w: RecordsWrite): OrgThread {
  if (t.movedTo || t.mergedInto) return t;
  // One read of the card for its three readings of what waits (thread-status5.ts): the card does not change while they run.
  const nowMs = Date.parse(w.at), { requests, in: place } = inOneRead(() => recordsNow(t as unknown as Status5Thread, nowMs)), msgs = t.messages as Msg[];
  const byId = new Map(msgs.map((m) => [m.id, m])), inWas = new Map([...msgs, ...[t.opener, ...msgs].flatMap(repliesOf)].flatMap((x) => (x.id && x.in ? [[x.id, x.in] as const] : [])));
  const had = new Set((w.was ? [w.was.opener, ...w.was.messages] : []).flatMap((h) => [h?.id, ...repliesOf(h).map((r) => r.id)])), isNew = (id: string): boolean => !had.has(id);
  // Words that answer none of his (a merge's own, or said with no name while several of his wait) make none of them had.
  const filed = [t.opener, ...msgs].flatMap(repliesOf).filter((r) => r.id && r.by !== 'human' && isNew(r.id)), wrote = filed.filter((r) => !r.noAnswer), words = new Set(wrote.map((r) => r.id!));
  // An answer to one more message of his, in words that stand there already: no message of its own, and said to him all the same.
  const answerOf = new Map((w.was?.messages ?? []).map((m) => [m.id, markedAnswer(m)]));
  const standsFor = (m: Msg, text: string): boolean => repliesOf(m).some((r) => r.text === text) || (m.req !== undefined && msgs.some((h) => (h.reqNode ?? '') === (m.reqNode ?? '') && repliesOf(h).some((r) => r.text === text && r.for?.includes(m.req!))));
  const answers = new Map(w.moves ? [] : msgs.flatMap((m) => { const { id } = m, a = markedAnswer(m), old = answerOf.get(id); return a?.text && (a.text !== old?.text || a.at !== old?.at) && standsFor(m, a.text) ? [[id, a.at] as const] : []; }));
  const saidAt = w.turnEnd ?? [...wrote.map((r) => r.at), ...answers.values()].sort().at(-1);
  // One he wrote after the agent said these words was not before it, though a turn's end files them later.
  const reached = (id: string): boolean => !unreadByNode(byId.get(id)!) && (saidAt === undefined || byId.get(id)!.at <= saidAt);
  const closes = !w.moves && !!t.closed && t.closed.by !== 'human' && t.closed.at !== w.was?.closed?.at;
  const named = (q: RequestRead): boolean => q.his.some((id) => w.line?.reqs?.includes(byId.get(id)!.req ?? 0));
  const about = w.moves ? [] : closes ? [...requests] : requests.filter((q) => named(q) || q.replies.some((id) => words.has(id)) || q.his.some((id) => answers.has(id)));
  // A decision that ended by its own item (a letter withdrawn, a choice made on a Board) is no word of the agent's.
  if (!w.moves && !about.length && t.by !== 'human' && (w.line || (w.was ? w.was.state !== t.state && w.was.state !== 'needs' : t.by !== undefined))) {
    const last = msgs.filter((m) => !unreadByNode(m)).at(-1)?.id, going = requests.find((q) => last !== undefined && q.his.includes(last)) ?? requests.at(-1);
    if (going) about.push(going);
  }
  const stands: RequestRecord['said'] = closes ? 'done' : snoozedNow(t as never, nowMs) || putAside(t as unknown as Status5Thread) ? 'snoozed' : t.state === 'answered' || t.state === 'needs' ? 'done' : 'wip';
  // One the line does not name, answered in the same reply: as the words said there read, whatever the card goes on with.
  const saysOf = (q: RequestRead): RequestRecord['said'] => {
    if (closes || (w.line ? !w.line.reqs || named(q) : w.was?.state !== t.state)) return stands;
    const last = wrote.filter((r) => q.replies.includes(r.id!)).at(-1), its = q.his.filter((id) => answers.has(id));
    return last ? (last.kind === 'update' ? 'wip' : 'done') : its.length ? (its.some((id) => byId.get(id)!.answer?.interim) ? 'wip' : 'done') : stands;
  };
  // Handed on or held in this write, and no line of the agent said done of it. Words that stand for another Request hold nothing here.
  // Words the agent wrote through an older release, which keeps no records: its Request stands as the older fields say.
  const unkept = new Set([t.opener, ...msgs].flatMap(repliesOf).flatMap((r) => (r.id && r.by !== 'human' && r.in === undefined && !isNew(r.id) ? [r.id] : [])));
  const wasHeld = new Set((w.was?.messages ?? []).flatMap((m) => (m.answer?.interim ? [m.id] : []))), lineDone = w.line?.kind === 'answer' || !!w.line?.done;
  const holdsIt = (m: Msg): boolean => { const a = markedAnswer(m); return !!a?.handedTo?.length || !a?.text || standsFor(m, a.text); };
  const heldNow = (id: string): boolean => !wasHeld.has(id) && !lineDone && holdsIt(byId.get(id)!) && !(t.state === 'answered' && (t.lineState ?? '') > byId.get(id)!.at);
  const given = new Map<string, string>(), taken = new Set<string>(), gone = !!w.was?.movedTo || !!w.was?.mergedInto, own = new Map(gone ? [] : (w.was?.reqs ?? []).map((r) => [r.id, r]));
  const mine = (id: string): boolean => !taken.has(id) && (w.goesOn?.get(id) ?? t.id) === t.id;
  // The last of these the agent had, up to the first it had not: also where the message it was named by went to another card.
  const sawIn = (his: readonly string[]): string | undefined => { const not = his.findIndex((id) => inWas.has(id) && !w.seen(id)); return (not < 0 ? his : his.slice(0, not)).filter(w.seen).at(-1); };
  // On a card with no records yet, what he writes in this write is newer than all the agent had.
  const hadOf = (his: readonly string[], sawTo: string | undefined): string | undefined => { const now = his.findIndex(isNew); return now < 0 || his.indexOf(sawTo ?? '') < now ? sawTo : his[now - 1]; };
  const kept = requests.map((q): RequestRecord => {
    const { his, replies, said, sawTo, held, with: to, ...rest } = q, all = [...his, ...replies], from = [...new Set(all.flatMap((id) => inWas.get(id) ?? []))];
    const its = [own, w.earlier].flatMap((of) => from.flatMap((id) => of.get(id) ?? [])), before = its.find((r) => !taken.has(r.id)) ?? its[0];
    const id = [before?.id, q.id, ...all].find((x) => x !== undefined && mine(x)) ?? q.id, asked = his.length > 0 && his.every(isNew) && !before;
    taken.add(id); given.set(q.id, id);
    const is = about.includes(q) ? { said: saysOf(q), sawTo: filed.length && !wrote.length && !closes ? sawIn(his) : his.filter(reached).at(-1) } : before && !replies.some((id) => unkept.has(id)) ? { said: before.said, sawTo: sawIn(his) } : asked && !w.moves ? { said: 'done' as const, sawTo: undefined } : { said, sawTo: w.moves ? sawTo : hadOf(his, sawTo) };
    if (!w.moves && is.said === 'done' && held?.some(heldNow)) Object.assign(is, { said: 'wip', sawTo: his.filter(reached).at(-1) });
    return { ...rest, id, said: is.said, ...(is.sawTo ? { sawTo: is.sawTo } : {}), ...(to && is.said !== 'done' ? { with: to } : {}) };
  });
  const inOf = (id: string | undefined): string | undefined => given.get(place.get(id ?? '') ?? '');
  const put = <T extends { id?: string; in?: string }>(x: T): T => { const to = inOf(x.id); if (x.in === to) return x; const { in: _in, ...r } = x; return (to ? { ...r, in: to } : r) as T; };
  const headed = <T extends object>(h: T): T => { const all = (h as { replies?: ThreadReply[] }).replies, next = all?.map(put); return next?.some((r, i) => r !== all![i]) ? { ...h, replies: next } : h; };
  const messages = msgs.map((m) => put(headed(m))), opener = t.opener && headed(t.opener), same = JSON.stringify(kept) === JSON.stringify(t.reqs ?? []);
  if (same && opener === t.opener && messages.every((m, i) => m === msgs[i])) return t;
  const { reqs: _reqs, ...rest } = t;
  return { ...rest, messages, ...(opener ? { opener } : {}), ...(kept.length ? { reqs: kept } : {}) } as OrgThread;
}

const away = (t: OrgThread): boolean => !!t.movedTo || !!t.mergedInto;
/** Every record of `threads`, by id: what a write reads a Request by that came from another card of the task. A card merged away keeps an older copy, which no card left here says over. */
export const recordsOf = (threads: readonly OrgThread[]): Map<string, RequestRecord> => new Map([...threads.filter(away), ...threads.filter((t) => !away(t))].flatMap((t) => (Array.isArray(t.reqs) ? t.reqs : [])).map((r) => [r.id, r]));

/**
 * The card each record goes on at whose messages this write left on two (a split inside one Request), by record id: the one that holds the
 * message it is named after, else the one it was on. The other part gets an id of its own, so no card reads what is said of the other. Pure.
 */
export function recordsGoOn(was: readonly OrgThread[], now: readonly OrgThread[]): Map<string, string> {
  const had = new Map(was.map((t) => [t.id, t])), here = now.filter((t) => !away(t)), changed = here.filter((t) => had.get(t.id) !== t), out = new Map<string, string>();
  const inOf = (t: OrgThread): Set<string> => new Set([...(t.messages as Msg[]), ...[t.opener, ...t.messages].flatMap(repliesOf)].flatMap((x) => x.in ?? []));
  const keeps = (t: OrgThread | undefined, id: string): boolean => !!t && !away(t) && !!t.reqs?.some((r) => r.id === id);
  const held = changed.map((t) => ({ t, ids: inOf(t) }));
  for (const id of new Set(held.flatMap(({ t, ids }) => [...ids].filter((x) => !keeps(had.get(t.id), x))))) {
    const on = [...held.filter((h) => h.ids.has(id)).map((h) => h.t), ...here.filter((t) => had.get(t.id) === t && keeps(t, id))];
    if (on.length > 1) out.set(id, (on.find((t) => (t.messages as Msg[]).some((m) => m.id === id && m.in === id)) ?? on.find((t) => keeps(had.get(t.id), id)) ?? on[0]!).id);
  }
  return out;
}

/** Which messages of his the agent had, by the records of `threads`: those of a Request up to its `sawTo`, which counts though it names no Request itself (a way back took that off it). */
export function seenIn(threads: readonly OrgThread[]): (id: string) => boolean {
  const build = (): Set<string> => {
    const out = new Set<string>();
    for (const t of threads) {
      if (away(t) || !Array.isArray(t.reqs)) continue;
      const saw = new Map(t.reqs.map((r) => [r.id, r.sawTo])), past = new Set<string>(), named = new Map(t.reqs.flatMap((r) => (r.sawTo ? [[r.sawTo, r.id] as const] : [])));
      for (const m of [...(t.messages as Msg[])].reverse()) {
        const of = m.in ?? named.get(m.id);
        if (of === undefined) continue;
        if (saw.get(of) === m.id) past.add(of);
        if (past.has(of)) out.add(m.id);
      }
    }
    return out;
  };
  let all: Set<string> | undefined;
  return (id) => (all ??= build()).has(id);
}
