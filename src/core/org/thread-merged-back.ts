/**
 * What merges took from him, put back on the thread that stayed (step `merged_replies` of thread-one-shape-run.ts; the
 * loss: thread-merged-lost.ts). Each reply is a message of its own again, with its own id, time and words, under the
 * message or first post where the first post it stood under is now. Pure.
 *
 * What it asks of him is told by its record, never by its words:
 *  - read by him then: read, as it was;
 *  - marked as only telling how the work went: handled, as such words are today;
 *  - an answer, news (an update nobody marked is counted apart, `unmarked`: another thread's first post is one), a question nobody answered, or one that cannot be told: his to read. A question is
 *    over since its thread went (as one a newer question took over): no choices wait under it, its words stay. One he had
 *    put aside is put aside no more.
 * It never moves what the thread waits for: beside a decision that waits, or where it would read as the answer to an older
 * message of his, an answer comes back as news; and nothing goes under a message that still waits for its answer, for any
 * word there would read as one. A thread where anything else he has to read or answer would change gets nothing, and is named.
 *
 * And his act on a reply that a merge brought along with only the old read mark, where a source shows he did it.
 */
import { actSettlesDecision, hisOwnAct, replyPlace, standingAsk, type ReplyAct, type ThreadReply } from './thread-requests.js';
import { REPLY_ID_RE } from './thread-message-fields.js';
import { countThread, isRaw, refOf, repliesIn, withHeads, type Raw, type ShapeCounts } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { statusItemsOf, type Status5Thread } from './thread-status5.js';
import { newReplyId, type OrgThread } from './threads-model.js';

/** A reply under the first post of `gone` before that thread was merged, as a source has it. `first`: the id of that first post. */
export interface LostPut { gone: string; first?: string; merged_at: string; source: string; version_at: string; reply: Raw }
/** His act on a reply that is still there (`reply`: its id or name, under his message `message`). */
export interface LostAct { message: string; reply: string; acted: Raw }
/** What one kept thread gets back. */
export interface Lost { put: LostPut[]; acts: LostAct[] }

/** As a reply comes back: his to read, read by him, or only telling (`marked`: its record says so). */
export type PutMark = 'unread' | 'read' | 'told';
export interface PutBack {
  made: Raw;
  put: Array<{ reply: string; gone: string; mark: PutMark; by: 'act' | 'marked' | 'unmarked' | 'his'; as_news: boolean }>;
  acts: string[];
  left: Array<{ reply: string; /** Not for an act that is not given back. */ gone?: string; why: 'there' | 'no_message' | 'only_one_that_waits' | 'would_change_more' }>;
}

const isStr = (x: unknown): x is string => typeof x === 'string';
const actOf = (r: Raw): ReplyAct | undefined => (isRaw(r.acted) ? r.acted.how as ReplyAct : undefined);

/** What the record of a lost reply says it is to him. */
export function markOf(r: Raw): Pick<PutBack['put'][number], 'mark' | 'by'> {
  const how = actOf(r);
  if (r.told === true || how === 'told' || r.kind === 'working') return { mark: 'told', by: 'marked' };
  if (how) return { mark: 'read', by: 'act' };
  return { mark: 'unread', by: r.kind === 'update' && r.said !== true ? 'unmarked' : 'his' };
}

/** The message (or first post) of `t` a lost reply goes under, of those that wait for no answer (`waits`: those that do): where its first post was filed, else the newest that was there at the merge. */
function headFor(t: Raw, p: LostPut, waits: ReadonlySet<unknown>): Raw | undefined {
  const heads: Raw[] = [];
  withHeads(t, (h) => { if (h.req !== undefined && !waits.has(h.id)) heads.push(h); return h; });
  return heads.find((h) => p.first !== undefined && repliesIn(h).some((r) => r.id === p.first))
    ?? heads.find((h) => repliesIn(h).some((r) => isRaw(r.was) && r.was.thread === p.gone))
    ?? [...heads].reverse().find((h) => isStr(h.at) && h.at <= p.merged_at) ?? heads[0];
}

/** `kept` with what it lost back on it. `there`: the ids of every reply of its node, those put here added. */
export function putBack(kept: Raw, lost: Lost, read: ReadBy, now: number, there: Set<unknown>): PutBack {
  const t = read(kept), waits = new Set<unknown>(t && !t.closed ? statusItemsOf(t as unknown as Status5Thread).flatMap((x) => (x.owed ? x.boxes ?? [] : [])) : []);
  const was = asks(kept, read, now), fits = (b: PutBack): boolean => {
    const is = asks(b.made, read, now);
    return was.decisions === is.decisions && was.unanswered === is.unanswered && is.unread === was.unread + b.put.filter((x) => x.mark === 'unread').length - b.acts.length;
  };
  const [plain, news] = [false, true].map((asNews) => build(kept, lost, there, waits, asNews)) as [PutBack, PutBack];
  // A closed thread waits for nothing.
  const out = [plain, news].find(fits) ?? (t?.closed ? news : undefined);
  if (!out) return { made: kept, put: [], acts: [], left: [...lost.put.map((p) => ({ reply: refOf(p.reply), gone: p.gone })), ...lost.acts.map((a) => ({ reply: a.reply }))].map((x) => ({ ...x, why: 'would_change_more' as const })) };
  for (const x of out.put) there.add(x.reply);
  return out;
}
/** What it would ask of him, a closed one as if it were open: it may be opened again. */
const asks = ({ closed: _closed, ...t }: Raw, read: ReadBy, now: number): ShapeCounts => countThread(t, read(t), now);

function build(kept: Raw, lost: Lost, there: ReadonlySet<unknown>, waits: ReadonlySet<unknown>, asNews: boolean): PutBack {
  const out: PutBack = { made: kept, put: [], acts: [], left: [] };
  const under = new Map<Raw, Raw[]>(), names = new Map<string, string>(), ids = new Set<unknown>();
  let next = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  const all = [...lost.put].sort((a, b) => String(a.reply.at).localeCompare(String(b.reply.at)));
  for (const p of all) {
    const { name, n, replaces, was, for: _for, placed: _placed, snoozed: _aside, replyTo, ...r } = p.reply;
    const id = isStr(r.id) && REPLY_ID_RE.test(r.id) ? r.id : newReplyId(`${String(kept.id)}|${p.gone}|${String(name)}|${String(r.at)}|back`);
    const head = headFor(kept, p, waits);
    if (there.has(id) || ids.has(id) || !head) { out.left.push({ reply: id, gone: p.gone, why: head ? 'there' : waits.size ? 'only_one_that_waits' : 'no_message' }); continue; }
    const mine = under.get(head) ?? under.set(head, []).get(head)!, had = [...repliesIn(head), ...mine];
    const round = isStr(head.round) ? head.round : 'A', place = had.reduce((k, x) => Math.max(k, isStr(x.name) ? replyPlace(x.name) : 0), 0) + 1;
    const { mark, by } = markOf(p.reply), over = r.kind === 'ask' && !actSettlesDecision(actOf(r));
    const kind = mark === 'told' ? 'update' : over ? 'answer' : r.kind, named = isStr(replaces) ? names.get(`${p.gone} ${replaces}`) : undefined;
    const news = kind === 'answer' && (asNews || !!standingAsk(repliesIn(head) as unknown as ThreadReply[], kept as unknown as OrgThread));
    // What it answered went with its thread, but for a message that is here too.
    const to = isRaw(replyTo) && replyTo.thread === p.gone && (replyTo.id === p.first || all.some((x) => x.reply.id === replyTo.id)) ? { thread: kept.id, id: replyTo.id } : isRaw(replyTo) && replyTo.thread !== p.gone ? replyTo : undefined;
    mine.push({
      ...r, id, name: `${round}${place}`, kind: news ? 'update' : kind,
      ...(mark === 'told' ? { told: true, ...(isRaw(r.acted) ? {} : { acted: { at: r.at, how: 'told' } }) } : {}),
      ...(named ? { replaces: named } : {}), ...(to ? { replyTo: to } : {}),
      ...(next !== undefined ? { n: next++ } : {}), ...(typeof n === 'number' ? { was: { thread: p.gone, n, ...(isRaw(was) ? { was } : {}) } } : {}),
    });
    names.set(`${p.gone} ${String(name)}`, `${round}${place}`); ids.add(id);
    out.put.push({ reply: id, gone: p.gone, mark, by, as_news: news });
  }
  const made = withHeads(kept, (h) => {
    const acts = lost.acts.filter((a) => a.message === h.id);
    if (!under.has(h) && !acts.length) return h;
    const replies = (Array.isArray(h.replies) ? h.replies as unknown[] : []).map((r) => {
      const a = isRaw(r) && r.acted === undefined && r.told !== true && !isRaw(r.unread) ? acts.find((x) => x.reply === refOf(r)) : undefined;
      if (!a) return r;
      out.acts.push(a.reply);
      return { ...(r as Raw), acted: a.acted };
    });
    return { ...h, replies: [...replies, ...(under.get(h) ?? [])] };
  });
  if (out.put.length || out.acts.length) out.made = out.put.length && next !== undefined ? { ...made, nextN: next } : made;
  return out;
}

/** His own act on `was`, a reply as a source has it under his message `m` of the thread `t`: on it, or his Acknowledge of the whole card after it came. */
export function hisActIn(t: Raw, m: Raw, was: Raw): Raw | undefined {
  if (isRaw(was.acted)) return hisOwnAct(actOf(was)) ? was.acted : undefined;
  const came = [was.filedAt, was.at].filter(isStr).sort().pop(), joined = [m.mergedAt, m.arrivedAt].filter(isStr).sort().pop() ?? '';
  return isStr(t.ackedAt) && came !== undefined && t.ackedAt >= came && t.ackedAt >= joined ? { at: t.ackedAt, how: 'ack' } : undefined;
}
