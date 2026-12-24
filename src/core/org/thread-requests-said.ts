/**
 * The server's check of the place a card line names for its reply (experiment threads_reply_said;
 * reply-said.ts SaidLine `reqs` from continues="#56 #57", `replaces` from replaces="#57 A2"), run by
 * the requests write layer (thread-requests-write.ts withRequests) on the thread as the write left it,
 * before its replies are filed (thread-requests-replies.ts fileReplies `place`). A brake, not only
 * words in a prompt: a number the agent invents, or one it cannot take, is refused here, and only that
 * place is dropped. The reply is still filed, by today's rule (his newest request, the message the
 * turn answered), and the line's state is still written; the refusal is told to the session once at
 * the turn's end (threads-store.ts mutateThreads notes it on the line, reply-card.ts tells it through
 * reply-card-told.ts).
 *
 * continues: each number is a request of the line's thread (its own number first, when another node's
 * request with the same number sits there too). The place is the newest named; the others are named
 * in `for`. A line on a thread closed or gone whose numbers all live on one other thread of the node is that
 * thread's line (requestThreadOf, read where the turn's lines are named: reply-card-decision.ts
 * cardsNowRead); on an open thread a number of another is refused naming that thread, an unknown one with
 * the thread's numbers.
 * replaces: the request as above, then the reply it corrects: the one named (a name replaced already
 * is the newest of its chain), else the node's newest answer or news there. Never a decision (changed
 * with decision="same|new"), the first post that opened the request (a trigger's or a mail's), or a
 * request with nothing to replace. A request another node numbered is corrected as any other (2026-12-21).
 * A needs line takes no continues: its decision stays under his newest request.
 * A thread closed before the write, or moved away, takes no place at all.
 * Pure.
 */
import { movedAway, type OrgThread } from './threads-model.js';
import { isPointerThread, requestKey, splitRequestKey, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import type { SaidLine } from './reply-said.js';

/** Why a line's place was not applied. */
export type SaidRefusalCode = 'closed' | 'moved' | 'unknown' | 'elsewhere' | 'branched' | 'noreply' | 'decision' | 'opener' | 'nothing' | 'needs' | 'own';

/**
 * One attribute of a line that was not applied, and the words the session is told at the turn's end
 * (`text`). `attr`: the attribute as the line wrote it; `why`: the reason alone, which names the
 * corrected place (the thread's numbers, or where the request is now), for the Stop check's own text
 * before anything is filed (reply-card-stop.ts CARD_STOP_LINES.said). `same`, `follows`: request-words-write.ts.
 */
export interface SaidRefusal { thread: string; what: 'continues' | 'replaces' | 'same' | 'follows'; code: SaidRefusalCode; attr: string; why: string; text: string }

/** Where the words a line's write put on its thread are filed: under `key`, naming `for`, correcting `replaces`. */
export interface SaidPlace { key: string; for?: number[]; replaces?: string }

/** The node's own request numbers on its live threads, where each is now: built once per write, only when a line names a number. */
export type RequestHomes = ReadonlyMap<number, OrgThread>;

/** Where each own number lives among these threads (pointers and moved-away copies hold none). Pure. */
export function requestHomes(threads: readonly OrgThread[]): Map<number, OrgThread> {
  const out = new Map<number, OrgThread>();
  for (const t of threads) {
    if (isPointerThread(t) || movedAway(t)) continue;
    const op = t.opener as { req?: number; reqNode?: string } | undefined;
    if (op?.req !== undefined && !op.reqNode) out.set(op.req, t);
    for (const m of t.messages as Array<{ req?: number; reqNode?: string }>) if (m.req !== undefined && !m.reqNode) out.set(m.req, t);
  }
  return out;
}

/** A request as the session reads it: "#57", or "#57 (from node-x)" for another node's. */
function label(key: string): string {
  const { node, req } = splitRequestKey(key);
  return node ? `#${req} (from ${node})` : `#${req}`;
}

/** The attributes that place a reply. */
type Place = Exclude<SaidRefusal['what'], 'same' | 'follows'>;

/** The line's attribute as it was written. */
function written(s: SaidLine, what: Place): string {
  if (what === 'continues') return `continues="${(s.reqs ?? []).map((n) => `#${n}`).join(' ')}"`;
  return `replaces="#${s.replaces!.req}${s.replaces!.name ? ` ${s.replaces!.name}` : ''}"`;
}

/** `under`: the request the reply went under all the same (a continues that held beside a refused replaces); none, the rule's place. */
const refusalOf = (s: SaidLine, what: Place, code: SaidRefusalCode, why: string, under: string | null = null): SaidRefusal => ({
  thread: s.thread, what, code, attr: written(s, what), why,
  text: `${s.thread}: its line's ${written(s, what)} was not applied (${why}), so its reply was filed ${under ? `under ${label(under)}` : 'where Walnut places it by itself'}.`,
});

/** The request `n` names on this thread: its own number first, else another node's of that number. Pure. */
export function keyOf(e: Edit, n: number): string | null {
  const keys = e.keys();
  const own = requestKey(n);
  if (keys.includes(own)) return own;
  return keys.find((k) => splitRequestKey(k).req === n) ?? null;
}

/**
 * The words that end a refusal where `n` is also an item's number on this thread (thread_get's `n`: every message and
 * reply of it, counted from 1): the request that item is of. The two numbers look alike to an agent, so it is told, never guessed. Pure.
 */
function itemWords(e: Edit, n: number): string {
  const m = e.msgs.find((x) => x.n === n) ?? (e.opener?.n === n ? e.opener : undefined);
  const key = e.keys().find((k) => e.head(k)?.replies().some((x) => x.n === n)) ?? (m?.req !== undefined ? requestKey(m.req, m.reqNode) : undefined);
  return key ? `; ${n} is thread_get's own number (n) of an item under ${label(key)} here, so name ${label(key)} if you meant that one` : '';
}

/**
 * The ids of his messages on `t` that belong to the requests a line's continues names (`reqs`), as
 * validateSaid takes the attribute: each number read by keyOf, and none at all when one of them is no
 * request there (the whole attribute is refused and told), or the thread is closed, moved or a pointer.
 * The messages that line says its reply is for, read by the turn's end so the reply goes under the
 * message the requests layer files it for (reply-part-answers.ts partAnswers). Pure.
 */
export function continuedMessageIds(t: OrgThread, reqs: readonly number[] | undefined): string[] {
  if (!reqs?.length || isPointerThread(t) || t.movedTo || t.closed) return [];
  const e = new Edit(t);
  const keys = reqs.map((n) => keyOf(e, n));
  if (keys.some((k) => !k)) return [];
  const named = new Set(keys as string[]);
  return t.messages.filter((m) => m.req !== undefined && named.has(requestKey(m.req, m.reqNode))).map((m) => m.id);
}

/** Why `n` is not a request of this thread: on another thread (a sub-thread of it, or any), or none. Pure. */
export function notHere(e: Edit, n: number, homes: () => RequestHomes): { code: SaidRefusalCode; why: string } {
  const where = homes().get(n);
  if (where && where.id !== e.t.id) {
    return where.branchOf?.id === e.t.id
      ? { code: 'branched', why: `#${n} is on ${where.id} now, a sub-thread of ${e.t.id}: say it in ${where.id}'s line${itemWords(e, n)}` }
      : { code: 'elsewhere', why: `#${n} is on ${where.id}: say it in ${where.id}'s line${itemWords(e, n)}` };
  }
  const keys = e.keys();
  return { code: 'unknown', why: keys.length ? `#${n} is no request of ${e.t.id}; its requests: ${keys.map(label).join(', ')}${itemWords(e, n)}` : `#${n} is no request of ${e.t.id}, which has no numbered request yet` };
}

/** A reply that is the node's own words for him, not a decision nor the first post. */
const ownWords = (r: ThreadReply) => (r.from === 'answer' || r.from === 'summary') && r.kind !== 'ask';

/** The newest reply of the chain that replaced `r` (A1 replaced by A2, A2 by A3: A3). Pure. */
export function newestOfChain(replies: readonly ThreadReply[], r: ThreadReply): ThreadReply {
  const seen = new Set<string>([r.name]);
  let cur = r;
  for (;;) {
    const next = replies.find((x) => x.replaces === cur.name && !seen.has(x.name));
    if (!next) return cur;
    seen.add(next.name);
    cur = next;
  }
}

/** The reply `replaces` corrects under request `key`, or why there is none. Pure. */
function replacedOf(e: Edit, key: string, name: string | undefined): { name: string } | { code: SaidRefusalCode; why: string } {
  // Under another node's request too: any node corrects a reply on its thread (2026-12-21).
  const { req } = splitRequestKey(key);
  const replies = e.head(key)?.replies() ?? [];
  const decision = (n: string) => ({ code: 'decision' as const, why: `${n} under #${req} is a decision: a decision is changed with decision="same" or "new" on a needs line, never replaced` });
  const opener = (n: string) => ({ code: 'opener' as const, why: `${n} under #${req} is the first post that opened it, not an answer of yours` });
  if (name) {
    const hit = replies.find((r) => r.name === name);
    if (!hit) return { code: 'noreply', why: `#${req} has no reply ${name}; its replies: ${replies.length ? replies.map((r) => r.name).join(', ') : 'none'}` };
    const r = newestOfChain(replies, hit);
    if (r.kind === 'ask') return decision(r.name);
    if (r.from === 'opener') return opener(r.name);
    return { name: r.name };
  }
  for (let i = replies.length - 1; i >= 0; i--) {
    const r = replies[i]!;
    if (ownWords(r) && (r.kind === 'answer' || r.kind === 'update')) return { name: newestOfChain(replies, r).name };
  }
  const last = replies[replies.length - 1];
  if (last?.kind === 'ask') return decision(last.name);
  if (last?.from === 'opener') return opener(last.name);
  return { code: 'nothing', why: `nothing of yours to replace under #${req}` };
}

/**
 * The place a line names for the words its write puts on `e`'s thread, checked; and what was refused.
 * `before`: the thread before the write (closed already: no place). `homes`: where the node's own
 * numbers are now (asked only when a number is not on this thread). Pure.
 */
export function validateSaid(e: Edit, said: SaidLine, before: OrgThread | undefined, homes: () => RequestHomes): { place: SaidPlace | null; refused: SaidRefusal[] } {
  const asks = (['continues', 'replaces'] as const).filter((w) => (w === 'continues' ? !!said.reqs?.length : !!said.replaces));
  if (!asks.length) return { place: null, refused: [] };
  if (e.t.movedTo) return { place: null, refused: asks.map((w) => refusalOf(said, w, 'moved', `${e.t.id} moved to ${e.t.movedTo!.task}: it takes no place of yours`)) };
  if (e.t.closed && before?.closed) return { place: null, refused: asks.map((w) => refusalOf(said, w, 'closed', `${e.t.id} is closed`)) };
  const refused: Array<{ what: Place; code: SaidRefusalCode; why: string }> = [];
  // continues: every number on this thread, or the whole attribute is dropped.
  let cont: string[] | null = null;
  // A decision stays under his newest request (thread-requests-replies.ts): a needs line's continues
  // would be dropped unseen, so it is refused and told, as any other place (review 3b L3, 3d M3).
  if (said.reqs?.length && said.kind === 'ask') {
    refused.push({ what: 'continues', code: 'needs', why: 'a decision stays under his newest request, so a needs line names no earlier one' });
  } else if (said.reqs?.length) {
    const keys = said.reqs.map((n) => ({ n, key: keyOf(e, n) }));
    const miss = keys.find((x) => !x.key);
    if (miss) refused.push({ what: 'continues', ...notHere(e, miss.n, homes) }); else cont = keys.map((x) => x.key!);
  }
  let rep: { key: string; name: string } | null = null;
  if (said.replaces) {
    const key = keyOf(e, said.replaces.req);
    if (!key) refused.push({ what: 'replaces', ...notHere(e, said.replaces.req, homes) }); else {
      const r = replacedOf(e, key, said.replaces.name);
      if ('name' in r) rep = { key, name: r.name }; else refused.push({ what: 'replaces', ...r });
    }
  }
  if (!cont && !rep) return { place: null, refused: refused.map((r) => refusalOf(said, r.what, r.code, r.why)) };
  // The newest named request, in the thread's order, unless a correction names its own.
  const order = e.keys();
  const key = rep?.key ?? cont!.reduce((a, b) => (order.indexOf(b) > order.indexOf(a) ? b : a));
  const node = splitRequestKey(key).node;
  const others = [...new Set((cont ?? []).filter((k) => k !== key && splitRequestKey(k).node === node).map((k) => splitRequestKey(k).req))].sort((a, b) => a - b);
  return { place: { key, ...(others.length ? { for: others } : {}), ...(rep ? { replaces: rep.name } : {}) }, refused: refused.map((r) => refusalOf(said, r.what, r.code, r.why, key)) };
}

/**
 * The thread a line is written on when the one it names is not open here (closed, moved away, or gone): the one
 * other thread of the node every request it names lives on. An open thread keeps its own line, whatever number
 * stands in it (2026-12-24: an answer for one thread went onto another card and wrote its latest over, for a number
 * read off the thread itself): a number of another thread is refused there and told (validateSaid). Undefined when
 * the line keeps its thread. Pure.
 */
export function requestThreadOf(threads: readonly OrgThread[], thread: string, reqs: readonly number[]): string | undefined {
  if (!reqs.length || threads.some((x) => x.id === thread && !isPointerThread(x) && !movedAway(x) && !x.closed)) return undefined;
  const homes = requestHomes(threads);
  const where = [...new Set(reqs.map((n) => homes.get(n)?.id))];
  return where.length === 1 && where[0] && where[0] !== thread ? where[0] : undefined;
}

/** The numbers a line's word names: its continues and the request its replaces corrects. Pure. */
export const saidNumbers = (s: { reqs?: readonly number[]; replaces?: { req: number } }): number[] => [...(s.reqs ?? []), ...(s.replaces ? [s.replaces.req] : [])];

/**
 * What validateSaid refuses of one line's word on the threads as they stand, before any write: the
 * Stop check's dry run (reply-card-stop.ts), the same check the turn's end's write runs, on the file
 * that write will start from. The line's own write adds no request and no reply of the node before
 * the check, so what holds here holds there. A thread with no numbered request yet (written before
 * threads_requests, numbered whole by its node's next write) is left to that write: none here. Pure.
 */
export function saidRefusedNow(threads: readonly OrgThread[], given: SaidLine): SaidRefusal[] {
  // Written where the turn's end writes it (requestThreadOf).
  const home = requestThreadOf(threads, given.thread, saidNumbers(given));
  const said = home ? { ...given, thread: home } : given;
  const t = threads.find((x) => x.id === said.thread && !isPointerThread(x));
  const e = t ? new Edit(t) : null;
  if (!e?.keys().length) return [];
  let homes: RequestHomes | null = null;
  return validateSaid(e, said, t, () => (homes ??= requestHomes(threads))).refused;
}
