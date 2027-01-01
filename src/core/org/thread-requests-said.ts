/**
 * The server's check of the place a card line names for its reply
 * (reply-said.ts SaidLine `reqs` from continues="#56 #57", `replaces` from replaces="#57 A2"), run by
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
 * in `for`. A line is always
 * the thread's it names (2026-12-24: moved to the thread its number lived on, an answer went onto another card and
 * wrote its latest over): a number of another thread is refused naming that thread, an unknown one with
 * the thread's numbers.
 * replaces: the request as above, then the reply it corrects: the one named (a name replaced already
 * is the newest of its chain), else the node's newest answer or news there. Never a decision (changed
 * with decision="same|new"), the first post that opened the request (a trigger's or a mail's), or a
 * request with nothing to replace: refused then, but the words stay a plain reply under the request it names (2026-12-27: they
 * went under his newest question). A request another node numbered is corrected as any other (2026-12-21).
 * A needs line's continues is taken as any other: its decision is the reply to the requests it names (2026-12-26).
 * A thread closed before the write, or moved away, takes no place at all.
 * Pure.
 */
import { movedAway, type OrgThread } from './threads-model.js';
import { answerMark, answerReply, FIRST_ROUND, isPointerThread, isTold, replyPlace, requestKey, requestOn, splitRequestKey, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import type { SaidLine } from './reply-said.js';

/** Why a line's place was not applied. */
export type SaidRefusalCode = 'closed' | 'moved' | 'unknown' | 'elsewhere' | 'branched' | 'noreply' | 'decision' | 'opener' | 'nothing' | 'own' | 'apart' | 'which' | 'asked' | 'meant' | 'bare';

/**
 * One attribute of a line that was not applied, and the words the session is told at the turn's end
 * (`text`): the attribute as the line wrote it, and the corrected place (the thread's numbers, or where
 * the request is now). `same`, `follows`, `request`: request-words-write.ts. `answers`: the words named none of his
 * Requests while several waited (unnamed-answer.ts), on a line and on a thread_update alike.
 */
export interface SaidRefusal { thread: string; what: 'continues' | 'replaces' | 'same' | 'follows' | 'request' | 'answers' | 'words'; code: SaidRefusalCode; text: string; /** `asked`: the messages of his that wait. */ his?: string[] }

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
type Place = Exclude<SaidRefusal['what'], 'same' | 'follows' | 'request' | 'answers'>;

/** The line's attribute as it was written. */
function written(s: SaidLine, what: Place): string {
  if (what === 'continues') return `request="${(s.reqs ?? []).map((n) => `#${n}`).join(' ')}"`;
  return `replaces="#${s.replaces!.req}${s.replaces!.name ? ` ${s.replaces!.name}` : ''}"`;
}

/** `under`: the request the reply went under all the same (a continues that held beside a refused replaces); none, the rule's place. */
const refusalOf = (s: SaidLine, what: Place, code: SaidRefusalCode, why: string, under: string | null = null): SaidRefusal => ({
  thread: s.thread, what, code,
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
 * The request a line means by `n`: the one of that number, else the one his message with that place on the card is in
 * (`meant`). thread_get gave every message its place there as "#12" (2026-12-26: an answer named so went under his newest
 * question, for no request had that number). A number that is both is the request's. A correction takes no such place while
 * another card holds a request of that number (validateSaid). Pure.
 */
export function requestAt(e: Edit, n: number): { key: string; meant?: true } | null {
  const key = keyOf(e, n);
  if (key) return { key };
  const m = e.msgs.find((x) => x.n === n), on = m && requestOn(m), at = on && requestKey(on.req, on.reqNode);
  return at && e.keys().includes(at) ? { key: at, meant: true } : null;
}

/** What `n` is where it is no request's number but a message's place on the card (requestAt `meant`). */
const placeWords = (n: number, key: string): string => `${n} is no request's number there but the place of his message in ${label(key)}`;
/** What a line that named such a place is told: where it was taken to, and the card that holds the request of that number (`home`), if one does. Pure. */
export const meantWords = (thread: string, given: string, n: number, key: string, home?: string): string =>
  `${thread}: its line's ${given} was read as ${label(key)}: ${placeWords(n, key)}${home ? `, and #${n} itself is on ${home}` : ''}. If you meant another, say it again with its number, or his message's id (tm-...).`;

/** The words that begin a refusal where `n` is the place on this thread of a reply of the node's: the request that reply is of. The two numbers look alike to an agent. Pure. */
function itemWords(e: Edit, n: number): string {
  const key = e.keys().find((k) => e.head(k)?.replies().some((x) => x.n === n)) ?? (e.opener?.n === n && e.opener.req !== undefined ? requestKey(e.opener.req, e.opener.reqNode) : undefined);
  return key ? `${n} is the place on this thread of an item under ${label(key)}: name ${label(key)} if you meant that one; ` : '';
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
  const keys = reqs.map((n) => requestAt(e, n)?.key);
  if (keys.some((k) => !k)) return [];
  const named = new Set(keys as string[]);
  return t.messages.filter((m) => m.req !== undefined && named.has(requestKey(m.req, m.reqNode))).map((m) => m.id);
}

/** Why `n` is not a request of this thread: on another thread (a sub-thread of it, or any), or none. An item's number of this thread is told first. Pure. */
export function notHere(e: Edit, n: number, homes: () => RequestHomes): { code: SaidRefusalCode; why: string } {
  const meant = itemWords(e, n), where = homes().get(n);
  if (where && where.id !== e.t.id) {
    return where.branchOf?.id === e.t.id
      ? { code: 'branched', why: `${meant}#${n} is on ${where.id} now, a sub-thread of ${e.t.id}: say it in ${where.id}'s line` }
      : { code: 'elsewhere', why: `${meant}#${n} is on ${where.id}: say it in ${where.id}'s line` };
  }
  const keys = e.keys();
  return { code: 'unknown', why: `${meant}${keys.length ? `#${n} is no request of ${e.t.id}; its requests: ${keys.map(label).join(', ')}` : `#${n} is no request of ${e.t.id}, which has no numbered request yet`}` };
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

/** The reply `replaces` corrects under request `key`, or why there is none. An old answer it names is filed in `e` first (fileOldSlot). */
function replacedOf(e: Edit, key: string, name: string | undefined, before: OrgThread | undefined): { name: string } | { code: SaidRefusalCode; why: string } {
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
    if (ownWords(r) && !isTold(r)) return { name: newestOfChain(replies, r).name };
  }
  const slot = fileOldSlot(e, key, before);
  if (slot) return { name: slot };
  const last = replies[replies.length - 1];
  if (last?.kind === 'ask') return decision(last.name);
  if (last?.from === 'opener') return opener(last.name);
  const shared = sharedAnswer(e, key);
  if (shared) return { code: 'nothing', why: `nothing of yours to replace under #${req}: the answer to it is ${shared.name} under ${label(shared.key)}, which it answers too; to correct it for both, say replaces="#${splitRequestKey(shared.key).req} ${shared.name}"` };
  return { code: 'nothing', why: `nothing of yours to replace under #${req}${replies.some(ownWords) ? ', where your words only told how the work goes' : ''}` };
}

/** The newest answer that stands under another request and names `key` as one it answers too (`for`). It is no reply of `key`'s, and may still be right for the other. Pure. */
function sharedAnswer(e: Edit, key: string): { key: string; name: string } | null {
  const { node, req } = splitRequestKey(key);
  const on = e.keys().filter((k) => k !== key && splitRequestKey(k).node === node).flatMap((k) => (e.head(k)?.replies() ?? []).filter((r) => ownWords(r) && !isTold(r) && r.for?.includes(req)).map((r) => ({ key: k, name: r.name, at: r.at })));
  return on.reduce<(typeof on)[number] | null>((a, b) => (!a || b.at > a.at ? b : a), null);
}

/**
 * An answer from before replies were stored stands only in its message's slot: filed as the reply it is, so a correction names
 * it and it stays readable behind the new one. Read from the thread `before` the write, whose own words may have taken the
 * slot. One that a write marked (`answerFiled`) is a reply somewhere already. Its name, or null for none.
 */
function fileOldSlot(e: Edit, key: string, before: OrgThread | undefined): string | null {
  const head = e.head(key), was = new Map((before?.messages ?? e.msgs).map((m) => [m.id, m as (typeof e.msgs)[number]]));
  const slot = e.msgs.flatMap((m, i) => {
    const old = was.get(m.id), a = old?.answer;
    return m.req !== undefined && requestKey(m.req, m.reqNode) === key && a?.text?.trim() && old!.answerFiled === undefined ? [{ i, a, read: old!.readAt, stands: m.answer?.text === a.text && m.answer.at === a.at }] : [];
  }).at(-1);
  // One answer in the slots of several requests is one reply, under the last of them (fileReplies): none of this one's to take back.
  if (!head || !slot || [...was.values()].some((m) => m.req !== undefined && requestKey(m.req, m.reqNode) !== key && m.answer?.text === slot.a.text && m.answer.at === slot.a.at)) return null;
  const { i, a, stands } = slot, replies = head.replies();
  const r = answerReply(a, e.round(key, FIRST_ROUND), !!slot.read, slot.read, replies.reduce((n, x) => Math.max(n, replyPlace(x.name)), 0) + 1);
  if (isTold(r)) return null;
  head.set({ replies: [...replies, stands ? { ...r, putOn: [e.msgs[i]!.id] } : r] }, new Map([[r.name, i]]));
  if (stands) e.setMessage(i, { answerFiled: answerMark(a) });
  return r.name;
}

/**
 * The place a line names for the words its write puts on `e`'s thread, checked; and what was refused.
 * `before`: the thread before the write (closed already: no place). `homes`: where the node's own
 * numbers are now (asked only when a number is not on this thread). `e` may take an old answer the line corrects (fileOldSlot).
 */
export function validateSaid(e: Edit, said: SaidLine, before: OrgThread | undefined, homes: () => RequestHomes): { place: SaidPlace | null; refused: SaidRefusal[] } {
  const asks = (['continues', 'replaces'] as const).filter((w) => (w === 'continues' ? !!said.reqs?.length : !!said.replaces));
  if (!asks.length) return { place: null, refused: [] };
  if (e.t.movedTo) return { place: null, refused: asks.map((w) => refusalOf(said, w, 'moved', `${e.t.id} moved to ${e.t.movedTo!.task}: it takes no place of yours`)) };
  if (e.t.closed && before?.closed) return { place: null, refused: asks.map((w) => refusalOf(said, w, 'closed', `${e.t.id} is closed`)) };
  const refused: Array<{ what: Place; code: SaidRefusalCode; why: string }> = [], meant: Array<SaidRefusal & { is: string }> = [];
  const at = (what: Place, n: number): string | null => {
    const got = requestAt(e, n), home = got?.meant ? homes().get(n)?.id : undefined;
    // A correction is never put on a guess: with a request of that number on another card, an answer here that was right would read as replaced.
    if (home && what === 'replaces') return null;
    if (got?.meant) meant.push({ thread: said.thread, what, code: 'meant', text: meantWords(said.thread, written(said, what), n, got.key, home), is: placeWords(n, got.key) });
    return got?.key ?? null;
  };
  // continues: every number on this thread, or the whole attribute is dropped.
  let cont: string[] | null = null;
  if (said.reqs?.length) {
    const keys = said.reqs.map((n) => ({ n, key: at('continues', n) }));
    const miss = keys.find((x) => !x.key);
    if (miss) refused.push({ what: 'continues', ...notHere(e, miss.n, homes) }); else cont = keys.map((x) => x.key!);
  }
  let rep: { key: string; name: string } | null = null;
  if (said.replaces) {
    const key = at('replaces', said.replaces.req);
    if (!key) refused.push({ what: 'replaces', ...notHere(e, said.replaces.req, homes) }); else {
      const r = replacedOf(e, key, said.replaces.name, before);
      if ('name' in r) rep = { key, name: r.name }; else {
        refused.push({ what: 'replaces', ...r });
        // It names his request all the same: its words stay there, a plain reply, unless a continues of the line holds.
        cont ??= [key];
      }
    }
  }
  // A place that did not hold is told as refused alone, with what the number was read as.
  const told = (under: string | null): SaidRefusal[] => [
    ...refused.map((r) => refusalOf(said, r.what, r.code, [...meant.filter((m) => m.what === r.what).map((m) => m.is), r.why].join('; '), under)),
    ...meant.filter((m) => !refused.some((r) => r.what === m.what)).map(({ is: _is, ...m }) => m)];
  if (!cont && !rep) return { place: null, refused: told(null) };
  // The newest named request, in the thread's order, unless a correction names its own.
  const order = e.keys();
  const key = rep?.key ?? cont!.reduce((a, b) => (order.indexOf(b) > order.indexOf(a) ? b : a));
  const node = splitRequestKey(key).node;
  const others = [...new Set((cont ?? []).filter((k) => k !== key && splitRequestKey(k).node === node).map((k) => splitRequestKey(k).req))].sort((a, b) => a - b);
  return { place: { key, ...(others.length ? { for: others } : {}), ...(rep ? { replaces: rep.name } : {}) }, refused: told(key) };
}
