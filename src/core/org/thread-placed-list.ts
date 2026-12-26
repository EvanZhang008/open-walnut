/**
 * A reply of the node that stands under the wrong Request of his, put under the message it answers: each named one by one,
 * by id (step `placed` of thread-one-shape-run.ts). Until 2026-12-26 a line that named the message by its place on the card
 * was read as naming a Request of that number (turn-words.ts and thread-requests-also.ts tell the two apart since), so the
 * words went to another question of his.
 *
 * It is moved by the write that moves any reply (thread-requests-replies.ts placedUnder): the same id, words, times, kind and
 * act, under that message's Request, named next there. It answers that message from now on, so a mark that it answered none
 * goes, and so does the copy of its words in the answer slot of the message it leaves: that one goes to the message it
 * answers, or, where another answer holds that slot, is gone (`copies`, in characters; the reply itself keeps every word).
 * The message it leaves may wait again: that is told by id, and is the one thing that may count otherwise. Pure.
 *
 * Refused, and named with why: a reply or a message that is not on the thread, the thread's first post, a decision that
 * waits on him, one under that Request already, a message with no number or of another node's numbering, one he wrote after
 * the reply, one the node took that very answer off, or a later one (`taken_off`: thread-answer-off.ts), a reply another
 * message names (`named`: the name would name nothing there), one that corrects a reply of the Request it leaves, and one
 * whose move would change how anything else of the thread reads.
 */
import { requestKey } from './thread-requests.js';
import { placedUnder } from './thread-requests-replies.js';
import { answerMayAttach, type ThreadAnswerOff } from './thread-answer-off.js';
import { messageStatus, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { waitsOn } from './thread-merged-back.js';
import { countThread, isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';
import { namesIt, type Placed, type ReadBy } from './thread-one-shape-once.js';
import type { OrgThread } from './threads-model.js';

export interface PlaceItem { thread: string; reply: string; message: string }
export const NOT_PLACED = ['reply_not_found', 'message_not_found', 'first_post', 'a_decision', 'already_there', 'no_number', 'another_node', 'before_message', 'taken_off', 'named', 'corrects', 'would_change_more'] as const;
type Why = (typeof NOT_PLACED)[number];
/** `from`, `to`: the numbers of his Requests it leaves and goes to. */
export interface OnePlaced { reply: string; message: string; from: number; to: number }
export interface PlacedList { made: Raw; done: OnePlaced[]; joined: Joined[]; /** Characters of the answer slots' copies that went. */ copies: number; /** His messages that wait for an answer now and did not, and those that waited and do not. */ waits_again: string[]; waits_no_more: string[]; refused: Array<{ reply: string; message: string; why: Why }> }

export function placeList(kept: Raw, items: ReadonlyArray<Omit<PlaceItem, 'thread'>>, read: ReadBy, now: number, named: ReadonlySet<string>): PlacedList {
  const out: PlacedList = { made: kept, done: [], joined: [], copies: 0, waits_again: [], waits_no_more: [], refused: [] };
  for (const { reply, message } of items) {
    const one = place(out.made, reply, message, read, now, named);
    if (typeof one === 'string') { out.refused.push({ reply, message, why: one }); continue; }
    out.made = one.made; out.done.push(one.done); out.joined.push(one.joined); out.copies += one.copies;
  }
  const [was, is] = [waitsOn(kept, read), waitsOn(out.made, read)], but = (a: ReadonlySet<unknown>, b: ReadonlySet<unknown>): string[] => [...a].filter((x) => !b.has(x)).map(String);
  out.waits_again = but(is, was); out.waits_no_more = but(was, is);
  return out;
}

const keyOf = (h: Raw): string | undefined => (typeof h.req === 'number' ? requestKey(h.req, h.reqNode as string | undefined) : undefined);

function place(t: Raw, reply: string, message: string, read: ReadBy, now: number, named: ReadonlySet<string>): { made: Raw; done: OnePlaced; joined: Joined; copies: number } | Why {
  const heads: Raw[] = [], all: Placed[] = [];
  withHeads(t, (head) => { heads.push(head); for (const r of repliesIn(head)) all.push({ head, r: r as Placed['r'] }); return head; });
  const it = all.find(({ r }) => r.id === reply), on = heads.find((h) => h !== t.opener && h.id === message);
  if (!it) return 'reply_not_found';
  if (!on) return 'message_not_found';
  if (it.r.from === 'opener') return 'first_post';
  if (it.r.kind === 'ask' && !it.r.acted) return 'a_decision';
  const [from, to] = [keyOf(it.head), keyOf(on)];
  if (from === undefined || to === undefined) return 'no_number';
  if (from === to) return 'already_there';
  if ((it.head.reqNode ?? '') !== (on.reqNode ?? '')) return 'another_node';
  if (Date.parse(String(on.at)) > Date.parse(it.r.at)) return 'before_message';
  if (!answerMayAttach(on as { answerOff?: ThreadAnswerOff }, it.r)) return 'taken_off';
  // Under a name of its own nobody there names, so whoever names it now would name nothing.
  if (namesIt(it, { head: on, r: { ...it.r, name: '' } }, all, heads, named)) return 'named';
  // What it corrects would read as the node's current answer again.
  if (all.some((x) => x.r !== it.r && x.r.name === it.r.replaces && keyOf(x.head) === from)) return 'corrects';
  if (!(t.messages as unknown[]).every(isRaw)) return 'would_change_more';

  const made = placedUnder(t as unknown as OrgThread, from, to, reply, message) as unknown as Raw;
  const [was, is] = [read(t), read(made)];
  if (!was || !is || !same(apartFrom(t, reply), apartFrom(made, reply)) || !same(asSaid(t, reply), asSaid(made, reply)) || !same(readsAs(was, [from, to], now), readsAs(is, [from, to], now))) return 'would_change_more';
  return {
    made, copies: countThread(t, was, now).characters - countThread(made, is, now).characters,
    joined: { head: on.id, into: refOf(it.r), from: it.head.id, gone: refOf(it.r), unread: false },
    done: { reply, message, from: it.head.req as number, to: on.req as number },
  };
}

/** The stored thread without the reply, and without what goes with it: the answer slots and their read marks. */
const apartFrom = (t: Raw, reply: string): Raw => withHeads(t, (head) => { const { answer: _a, answerFiled: _f, readAt: _r, ...h } = head; return { ...h, replies: repliesIn(head).filter((r) => r.id !== reply) }; });
/** The reply as it is wherever it stands: all but its name there, what it corrects there, and whom it answers. */
const asSaid = (t: Raw, reply: string): unknown[] => { const out: unknown[] = []; withHeads(t, (h) => { for (const { name: _n, replaces: _r, for: _for, noAnswer: _no, othersWaited: _o, byName: _b, ...r } of repliesIn(h)) if (r.id === reply) out.push(r); return h; }); return out; };

/** How every message of the node reads, this one too, and which of his wait but for those of the two Requests. */
function readsAs(t: OrgThread, requests: readonly string[], now: number): unknown {
  const items = statusItemsOf(t as unknown as Status5Thread), theirs = new Set(t.messages.filter((m) => requests.includes(keyOf(m as unknown as Raw) ?? '')).map((m) => m.id));
  return [
    items.filter((x) => x.item.author === 'node').map((x) => [x.key ?? x.boxes?.at(-1), messageStatus(x.item, now)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    items.flatMap((x) => (x.owed ? x.boxes ?? [] : [])).filter((id) => !theirs.has(String(id))).sort(),
  ];
}
