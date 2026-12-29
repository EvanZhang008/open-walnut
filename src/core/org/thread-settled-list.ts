/**
 * Replies he has nothing left to read in, named one by one after each was read against what came later (step `settled` of
 * thread-one-shape-run.ts): he acted on the matter, or a newer reply says it again. Each is stored handled by the node's
 * word, never as an act of his (`acted.how` done), with the time of the newer reply that holds it (`in`), as a reply
 * written with `covers` leaves the ones before it (thread-covered.ts, which takes all up to a time and so fits no list).
 * One with `unread` goes the other way: his to read again, for an old rule marked it read and he pressed nothing
 * (`acted.how` reply, or legacy), or this step marked it handled and it says what the newer one does not (`acted.how` done,
 * with `in`; a reply written with `covers` leaves the very same mark, so both are taken: the list is read by a person), or its
 * words were stored as only telling how the work goes (`acted.how` told) and hold news. It is marked as a reply marked unread by name is (thread-ack-undo.ts undoPress), so every
 * record that says he read these words goes with the act, and no later write makes the act anew.
 * One with `asks` is the question the card waits on, stored as a plain message by an old fault (thread-missed.ts): a question again,
 * its choices with it, whether he acknowledged its words or not. Refused once the card asks it no more or he answered it (`asks_no_more`).
 * Every word stays. Two of the same words may be made one, by the rule of older threads (thread-one-shape-once.ts). Pure.
 *
 * An item names a reply by its id, or the thread's own first post (`opener`, or that post's id): its read mark is the one
 * of its copy among its replies. One on a closed thread is marked only when the item says `closed` (the thread stays
 * closed, and any newer reply there may be its `in`: nothing on it is before him any more).
 *
 * Refused, and named with why: one not on the thread, one that is a decision, one he need not read already or has put
 * aside, a closed thread not said to be (an open one said to be closed: `not_closed`), and an `in` that is not there, not newer or nothing he still has before him (this list's own included);
 * for `unread`, one with an act of his own (`his_press`) or any other mark the node or the store put there (`other_mark`: done with no `in`), one that is unread
 * already, one that would then not read as his to read, one that would make any other message of the thread read otherwise
 * (`also_unread`, each by id: the mark ends his Acknowledge of the whole card), and one that would change what else he is asked (but words that only told are, as news, the answer to what he asked there);
 * and one whose words, or those of its `in`, are not the ones that were read: a reply may grow in place and keep its id.
 */
import { createHash } from 'node:crypto';
import { hisOwnAct, type ThreadReply } from './thread-requests.js';
import { DECISION_KEY, messageStatus, status5Of, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { asideNow, isOpenerCopy } from './thread-message-fields.js';
import { undoPress } from './thread-ack-undo.js';
import { asksUnsaid } from './thread-missed.js';
import { unreadReplyOf } from './thread-answer-facts.js';
import { exchangesOf } from './thread-view.js';
import type { OrgThread } from './threads-model.js';
import { countThread, isRaw, movedAs, repliesIn, storedReplies, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { saidOnce, type ReadBy } from './thread-one-shape-once.js';

/** `in`: the newer reply that says it again. `same`: a reply of the same words it is made one with, when that is safe. `unread`: his to read again, with neither of them. */
export interface SettleItem { thread: string; reply: string; in?: string; same?: string; unread?: true; /** The question its card waits on, a question again. */ asks?: true; /** Its thread is closed. */ closed?: true; /** What the words of the reply and of `in` were at the dry run (wordsAt). */ words?: Record<string, string> }
export const REFUSED = ['not_found', 'closed', 'not_closed', 'a_decision', 'words_changed', 'not_unread', 'put_aside', 'in_not_found', 'in_not_newer', 'in_not_before_him', 'stays_two', 'his_press', 'other_mark', 'unread_already', 'would_not_read', 'also_unread', 'would_change_more', 'asks_no_more'] as const;
export interface Settled {
  made: Raw; /** Questions again; `asksRead`: how many of those read as words to read till now. */ asks: string[]; asksRead: number; /** How many more decisions are counted with them: none where the card drew its question apart. */ asksMore: number; marked: string[]; /** His to read again. */ unread: string[]; /** How many of those he had put aside, and wait for their time again. */ aside: number; /** Messages of his that have their answer in one of those (words that only told were none). */ answered: number; joined: readonly Joined[]; twice: number;
  /** `stays_two`: it is handled as the others are, only not made one. */
  refused: Array<{ reply: string; why: (typeof REFUSED)[number]; /** The other messages that would read otherwise with it. */ also_unread?: string[] }>;
}

type Said = Raw & ThreadReply;
const markOf = (r: Raw): string => createHash('sha256').update(JSON.stringify([r.text ?? null, r.ask ?? null])).digest('hex');
/** How an item names a reply: by its id, and the first post's own (its copy among its replies has none) as `opener`. */
const nameOf = (r: Raw): string | undefined => (typeof r.id === 'string' ? r.id : isOpenerCopy(r) ? 'opener' : undefined);
/** Every reply of `t` by that name. */
function byName(t: Raw): Map<string, Said> {
  const out = new Map<string, Said>();
  withHeads(t, (h) => { for (const r of repliesIn(h)) { const n = nameOf(r); if (n) out.set(n, r as Said); } return h; });
  return out;
}
/** The name an item means: the first post may be named by its own id too. */
const meant = (t: Raw, reply: string): string => (isRaw(t.opener) && t.opener.id === reply ? 'opener' : reply);

/** `x`, found on `kept`, with a mark of the words it speaks of. */
export function wordsAt(kept: Raw, x: SettleItem): SettleItem {
  const words: Record<string, string> = {};
  const all = byName(kept), reply = meant(kept, x.reply);
  for (const n of [reply, x.in]) { const r = n === undefined ? undefined : all.get(n); if (r) words[n!] = markOf(r); }
  return { ...x, reply, words };
}
/** Acts he never made: an older mark read as one, and the mark of words stored as only telling how the work goes. */
const READ_BY_A_RULE: ReadonlySet<string> = new Set(['reply', 'legacy', 'told']);
/** Handled by the node's word for a newer reply says it: by this step, or by a write with `covers`. */
const heldByNewer = (r: Said): boolean => r.acted?.how === 'done' && !!r.acted.in;
const newer = (a: Said, b: Said): boolean => (a.at === b.at ? a.filedAt > b.filedAt : a.at > b.at);

export function settleList(kept: Raw, items: readonly SettleItem[], read: ReadBy, now: number, named: ReadonlySet<string>): Settled {
  const out: Settled = { made: kept, asks: [], asksRead: 0, asksMore: 0, marked: [], unread: [], aside: 0, answered: 0, joined: [], twice: 0, refused: [] };
  const byId = byName(kept), listed = new Set(items.map((x) => x.reply)), closed = isRaw(kept.closed);
  // What the page says of each is what decides: a mark no reader takes as one to read is none of his.
  const t = read(kept), says = t ? status5Of(t as unknown as Status5Thread, now).messages : {};
  const of = (n: string): string | undefined => says[n === 'opener' ? String((kept.opener as Raw | undefined)?.id) : n];
  const why = ({ reply, in: by, words, unread, asks, closed: said }: SettleItem): Settled['refused'][number]['why'] | null => {
    const r = byId.get(reply);
    if (!r) return 'not_found';
    if (closed !== !!said) return closed ? 'closed' : 'not_closed';
    if (r.kind === 'ask') return 'a_decision';
    if (words && [reply, by].some((id) => id !== undefined && byId.has(id) && words[id] !== markOf(byId.get(id)!))) return 'words_changed';
    if (asks) return asksUnsaid(kept, r) ? null : 'asks_no_more';
    if (unread) return !r.acted ? 'unread_already' : READ_BY_A_RULE.has(r.acted.how) || heldByNewer(r) ? null : hisOwnAct(r.acted.how) ? 'his_press' : 'other_mark';
    if (of(reply) !== 'read') return of(reply) === 'wait' ? 'put_aside' : 'not_unread';
    if (by === undefined) return null;
    const holds = byId.get(by);
    return !holds ? 'in_not_found' : !newer(holds, r) ? 'in_not_newer' : !closed && (!['read', 'decide'].includes(of(by) ?? '') || listed.has(by)) ? 'in_not_before_him' : null;
  };
  const go = new Map<string, SettleItem>();
  const again: string[] = [], ask: string[] = [];
  for (const x of items) { const no = why(x); if (no) out.refused.push({ reply: x.reply, why: no }); else if (x.asks) ask.push(x.reply); else if (x.unread) again.push(x.reply); else go.set(x.reply, x); }
  for (const x of go.values()) {
    if (x.same === undefined) continue;
    const once = go.has(x.same) ? saidOnce(out.made, read, now, named, new Set([x.reply, x.same])) : null;
    if (!once?.joined.length) { out.refused.push({ reply: x.reply, why: 'stays_two' }); continue; }
    out.made = once.made; out.joined = [...out.joined, ...once.joined]; out.twice += once.twice;
  }
  const at = new Date(now).toISOString();
  out.made = withHeads(out.made, (h) => (repliesIn(h).some((r) => go.has(nameOf(r) ?? '')) ? { ...h, replies: (h.replies as unknown[]).map((r) => {
    const x = isRaw(r) ? go.get(nameOf(r) ?? '') : undefined;
    if (!x) return r;
    out.marked.push(x.reply);
    return { ...(r as Raw), acted: { at, how: 'done', ...(x.in ? { in: byId.get(x.in)!.at } : {}) } };
  }) } : h));
  for (const reply of ask) {
    const made = withHeads(out.made, (h) => (repliesIn(h).some((r) => nameOf(r) === reply) ? { ...h, replies: (h.replies as unknown[]).map((r) => { if (!isRaw(r) || nameOf(r) !== reply) return r; const { acted: _read, ...rest } = r; return { ...rest, kind: 'ask' }; }) } : h));
    const was = countThread(out.made, read(out.made), now), after = countThread(made, read(made), now), more = after.decisions - was.decisions;
    // The question the card drew by itself, for no message of it asked, stands in this one again.
    const others = alsoMoved(read(out.made) as OrgThread, read(made) as OrgThread, reply, now).filter((x) => x !== DECISION_KEY);
    if (others.length) { out.refused.push({ reply, why: 'also_unread', also_unread: others }); continue; }
    if (more < 0 || more > 1 || after.unread > was.unread) { out.refused.push({ reply, why: 'would_change_more' }); continue; }
    out.made = made; out.asks.push(reply); out.asksMore += more; out.asksRead += was.unread - after.unread; out.answered += was.unanswered - after.unanswered;
  }
  // Words that only told answered nothing of his; as news they are the answer to what he asked there, which then waits no more.
  const answersNow = new Set(again.filter((x) => byId.get(x)?.acted?.how === 'told'));
  for (const reply of again) {
    const made = unreadAgain(out.made, reply, read, now), was = countThread(out.made, read(out.made), now), after = countThread(made, read(made), now);
    const others = alsoMoved(read(out.made) as OrgThread, read(made) as OrgThread, reply, now);
    if (others.length) { out.refused.push({ reply, why: 'also_unread', also_unread: others }); continue; }
    // One he had put aside is put aside again while its time is to come: it waits, and is no news.
    const is = status5Of(read(made) as unknown as Status5Thread, now).messages[reply === 'opener' ? String((kept.opener as Raw | undefined)?.id) : reply], aside = is === 'wait' && asideNow(byId.get(reply)!, isRaw(kept.opener) ? kept.opener : undefined, now);
    const no = is !== 'read' && !aside ? 'would_not_read' : after.unread !== was.unread + (aside ? 0 : 1) || after.decisions !== was.decisions || (answersNow.has(reply) ? after.unanswered > was.unanswered : after.unanswered !== was.unanswered) ? 'would_change_more' : null;
    if (no) out.refused.push({ reply, why: no }); else { out.made = made; out.unread.push(reply); if (aside) out.aside++; out.answered += was.unanswered - after.unanswered; }
  }
  return out;
}

/** The messages of the thread, but for the reply `id`, that read otherwise on `to` than on `from`: by their own status (one with no id by the message of his it is under), and as the list's older reading has an answer unread (thread-view.ts exchangesOf). */
function alsoMoved(from: OrgThread, to: OrgThread, id: string, now: number): string[] {
  const [was, is] = [from, to].map((t) => Object.fromEntries(statusItemsOf(t as unknown as Status5Thread).filter((x) => x.item.author === 'node').map((x) => [x.key ?? x.boxes?.at(-1) ?? '', messageStatus(x.item, now)]))) as [Record<string, string>, Record<string, string>];
  const its = storedReplies(from).find((r) => r.id === id)?.at;
  const unread = (t: OrgThread): string[] => exchangesOf(t).filter((x) => unreadReplyOf(x) && x.answer!.at !== its).map((x) => String(x.messages.at(-1)!.id));
  const before = new Set(unread(from));
  return [...new Set([...Object.keys({ ...was, ...is }).filter((k) => k !== id && was[k] !== is[k]), ...unread(to).filter((k) => !before.has(k))])];
}

/** `kept` with the reply `id` marked unread, by the one rule for it: only what that rule changes is put on the stored thread. */
function unreadAgain(kept: Raw, id: string, read: ReadBy, now: number): Raw {
  const from = read(kept) as OrgThread, to = undoPress(from, { boxes: [id] }, now, 'agent').thread;
  return movedAs(kept, from as unknown as Raw, to as unknown as Raw);
}
