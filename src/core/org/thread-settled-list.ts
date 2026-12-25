/**
 * Replies he has nothing left to read in, named one by one after each was read against what came later (step `settled` of
 * thread-one-shape-run.ts): he acted on the matter, or a newer reply says it again. Each is stored handled by the node's
 * word, never as an act of his (`acted.how` done), with the time of the newer reply that holds it (`in`), as a reply
 * written with `covers` leaves the ones before it (thread-covered.ts, which takes all up to a time and so fits no list).
 * Every word stays. Two of the same words may be made one, by the rule of older threads (thread-one-shape-once.ts). Pure.
 *
 * Refused, and named with why: one not on the thread, one that is a decision, one he need not read already or has put
 * aside, a closed thread, and an `in` that is not there, not newer or nothing he still has before him (this list's own included);
 * and one whose words, or those of its `in`, are not the ones that were read: a reply may grow in place and keep its id.
 */
import { createHash } from 'node:crypto';
import type { ThreadReply } from './thread-requests.js';
import { status5Of, type Status5Thread } from './thread-status5.js';
import { isRaw, repliesIn, storedReplies, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { saidOnce, type ReadBy } from './thread-one-shape-once.js';

/** `in`: the newer reply that says it again. `same`: a reply of the same words it is made one with, when that is safe. */
export interface SettleItem { thread: string; reply: string; in?: string; same?: string; /** What the words of the reply and of `in` were at the dry run (wordsAt). */ words?: Record<string, string> }
export const REFUSED = ['not_found', 'closed', 'a_decision', 'words_changed', 'not_unread', 'put_aside', 'in_not_found', 'in_not_newer', 'in_not_before_him', 'stays_two'] as const;
export interface Settled {
  made: Raw; marked: string[]; joined: readonly Joined[]; twice: number;
  /** `stays_two`: it is handled as the others are, only not made one. */
  refused: Array<{ reply: string; why: (typeof REFUSED)[number] }>;
}

type Said = Raw & ThreadReply;
const markOf = (r: Raw): string => createHash('sha256').update(JSON.stringify([r.text ?? null, r.ask ?? null])).digest('hex');
/** `x`, found on `kept`, with a mark of the words it speaks of. */
export function wordsAt(kept: Raw, x: SettleItem): SettleItem {
  const words: Record<string, string> = {};
  for (const r of storedReplies(kept)) if (r.id === x.reply || (x.in !== undefined && r.id === x.in)) words[String(r.id)] = markOf(r);
  return { ...x, words };
}
const newer = (a: Said, b: Said): boolean => (a.at === b.at ? a.filedAt > b.filedAt : a.at > b.at);

export function settleList(kept: Raw, items: readonly SettleItem[], read: ReadBy, now: number, named: ReadonlySet<string>): Settled {
  const out: Settled = { made: kept, marked: [], joined: [], twice: 0, refused: [] };
  const byId = new Map<string, Said>(), listed = new Set(items.map((x) => x.reply));
  withHeads(kept, (h) => { for (const r of repliesIn(h)) if (typeof r.id === 'string') byId.set(r.id, r as Said); return h; });
  // What the page says of each is what decides: a mark no reader takes as one to read is none of his.
  const t = read(kept), is = t && !t.closed ? status5Of(t as unknown as Status5Thread, now).messages : {};
  const why = ({ reply, in: by, words }: SettleItem): Settled['refused'][number]['why'] | null => {
    const r = byId.get(reply);
    if (!r) return 'not_found';
    if (isRaw(kept.closed)) return 'closed';
    if (r.kind === 'ask') return 'a_decision';
    if (words && [reply, by].some((id) => id !== undefined && byId.has(id) && words[id] !== markOf(byId.get(id)!))) return 'words_changed';
    if (is[reply] !== 'read') return is[reply] === 'wait' ? 'put_aside' : 'not_unread';
    if (by === undefined) return null;
    const holds = byId.get(by);
    return !holds ? 'in_not_found' : !newer(holds, r) ? 'in_not_newer' : !['read', 'decide'].includes(is[by] ?? '') || listed.has(by) ? 'in_not_before_him' : null;
  };
  const go = new Map<string, SettleItem>();
  for (const x of items) { const no = why(x); if (no) out.refused.push({ reply: x.reply, why: no }); else go.set(x.reply, x); }
  for (const x of go.values()) {
    if (x.same === undefined) continue;
    const once = go.has(x.same) ? saidOnce(out.made, read, now, named, new Set([x.reply, x.same])) : null;
    if (!once?.joined.length) { out.refused.push({ reply: x.reply, why: 'stays_two' }); continue; }
    out.made = once.made; out.joined = [...out.joined, ...once.joined]; out.twice += once.twice;
  }
  const at = new Date(now).toISOString();
  out.made = withHeads(out.made, (h) => (repliesIn(h).some((r) => go.has(String(r.id))) ? { ...h, replies: (h.replies as unknown[]).map((r) => {
    const x = isRaw(r) ? go.get(String(r.id)) : undefined;
    if (!x) return r;
    out.marked.push(x.reply);
    return { ...(r as Raw), acted: { at, how: 'done', ...(x.in ? { in: byId.get(x.in)!.at } : {}) } };
  }) } : h));
  return out;
}
