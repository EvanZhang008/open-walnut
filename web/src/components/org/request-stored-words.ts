/**
 * Words stored as a reply are drawn where that reply is stored, once, with its status and its key (experiment
 * threads_request_response; 2026-12-26, counted on his open cards: 55 answers stood under a later question, 4 of them not
 * read). Beside its replies a message of his still has the one place an answer had before them (`answer`), and the card's
 * boxes are made by it. With the words of another message's reply in it, a second later, that reply moved to the other
 * Request: the question looked unanswered, and the other said an answer it never got. With words no reply says, they stood
 * as one more paragraph with no status and no key. So, before anything else is drawn:
 *
 *   one reply filed under two of his messages   stands under the newest of them, where the store keeps one filed today
 *                                               (`for`: thread-requests-replies.ts storedOnce, thread-one-of-two.ts); the
 *                                               other says which Request has it (answeredWith), and one press reads both
 *   the old place says no reply of its message  the box says that message's own last reply
 *   a message with no reply at all              from before replies: the old place is all there is, and it is drawn, unless
 *                                               another message keeps those words as its reply
 *   the card's summary, held whole by a reply    a turn's reply that says its update again and more is stored as one: no box of
 *                                               its own beside it
 *
 * What is read or answered stays the server's word; a thread it serves no status for is drawn as before. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { Status5 } from '../../../../src/core/org/thread-status5';
import { within } from './request-more-answers';
import { ownPart, requestHeads, storedAlone } from './request-runs';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { req?: number; reqNode?: string; reactsTo?: unknown; replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;
const wordsOf = (text: string | undefined): string => flat(ownPart(text ?? ''));

/** One reply, filed twice a moment apart: the same words later, or after he wrote again, are another. */
function oneFiling(t: OrgThread): (a: string, b: string) => boolean {
  const his = t.messages.map((m) => m.at);
  return (a, b) => { const [from, to] = [a, b].sort() as [string, string]; return sameEnd(from, to) && !his.some((at) => at > from && at <= to); };
}

/** `t` with each reply under one message of his alone, and the message that has it for each it was taken from. */
function repliesOnce(t: OrgThread): { kept: OrgThread; homes: ReadonlyMap<string, string> } {
  const near = oneFiling(t);
  const said = new Map<string, Array<{ m: Msg; r: ThreadReply }>>();
  // A question put to him is a decision, with a box of its own.
  for (const m of t.messages as readonly Msg[]) for (const r of m.replies ?? []) {
    const k = r.kind === 'ask' ? '' : wordsOf(r.text);
    if (k) said.set(k, [...(said.get(k) ?? []), { m, r }]);
  }
  const homes = new Map<string, string>(), gone = new Set<ThreadReply>(), answers = new Map<ThreadReply, ThreadReply>();
  // The one the store would leave: under the newest that asked, one that answers none of his (`noAnswer`) last of all.
  const rank = ({ m, r }: { m: Msg; r: ThreadReply }): number => (r.noAnswer ? 2 : 0) + (m.reactsTo ? 1 : 0), at = new Map(t.messages.map((m, i) => [m.id, i]));
  for (const all of said.values()) {
    const left = all.length > 1 ? [...all].sort((a, b) => rank(a) - rank(b) || at.get(b.m.id)! - at.get(a.m.id)!) : [];
    while (left.length > 1) {
      const home = left.shift()!;
      for (const x of left.filter(({ m, r }) => m !== home.m && near(r.at, home.r.at))) {
        left.splice(left.indexOf(x), 1);
        gone.add(x.r);
        homes.set(x.m.id, home.m.id);
        // Told of one and the answer of the other: that answer, as the store makes them one.
        if (isTold(home.r) && !isTold(x.r)) answers.set(home.r, x.r);
      }
    }
  }
  if (!gone.size) return { kept: t, homes };
  const as = (r: ThreadReply): ThreadReply => { const x = answers.get(r); if (!x) return r; const { told: _told, acted: _acted, ...own } = r; return { ...own, kind: x.kind, ...(x.acted ? { acted: x.acted } : {}) }; };
  return { kept: { ...t, messages: (t.messages as readonly Msg[]).map((m) => (m.replies?.some((r) => gone.has(r) || answers.has(r)) ? { ...m, replies: m.replies.filter((r) => !gone.has(r)).map(as) } : m)) } as OrgThread, homes };
}

/** The message of his whose Request shows what `b`, a box with no words, was answered with: the same reply filed under both, or one said as an answer to both (`for`). */
export function answeredWith(t: OrgThread, b: Pick<Box, 'messages'>): string | undefined {
  const { kept, homes } = repliesOnce(t), mine = b.messages as readonly Msg[];
  return mine.map((m) => homes.get(m.id) ?? (m.req === undefined ? undefined : (kept.messages as readonly Msg[]).find((x) => x.id !== m.id && x.reqNode === m.reqNode && x.replies?.some((r) => r.for?.includes(m.req!)))?.id)).filter(Boolean).pop();
}

/** A card's boxes with each reply where the thread keeps it, and the thread as the rest of the drawing reads its replies (`kept`; which messages are one Request is read of `t` itself). */
export function asStored(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread): { boxes: CardBoxes<OrgThreadMessage>; kept: OrgThread } {
  const served = (t as { status5?: Status5 }).status5;
  if (!served) return { boxes, kept: t };
  const { kept } = repliesOnce(t);
  const byId = new Map((kept.messages as readonly Msg[]).map((m) => [m.id, m]));
  const owed = new Set(served.unanswered);
  const near = oneFiling(t), last = storedAlone(!!boxes.decision, true), heads = requestHeads(t);
  const holds = (m: Msg | undefined, words: string): boolean => !!m?.replies?.some((r) => within(r.text, words) || within(r.ask ?? '', words));
  const elsewhere = (b: Box, words: string): boolean => [...byId.values()].some((m) => !b.messages.some((x) => x.id === m.id) && !!m.replies?.some((r) => wordsOf(r.text) === words && near(r.at, b.at)));
  const bare = ({ text: _text, entry: _entry, seen: _seen, waits: _waits, ...b }: Box): Box =>
    ({ ...b, kind: 'waiting', at: b.asked ?? b.at, ack: null, ...(owed.has(b.messages[b.messages.length - 1]!.id) ? {} : { waits: false as const }) });
  // `b` with the words of its message `at`. Filed at one moment under two Requests, the two are one box of the card, whose words go to the last of them: cut after the one that has them.
  const upTo = (b: Box, at: number, words: string): Box[] => {
    const next = b.messages.findIndex((m, i) => i > at && heads.get(m.id)?.id !== heads.get(b.messages[at]!.id)?.id);
    if (next < 0 || b.messages.slice(next).some((m) => holds(byId.get(m.id), words))) return [b];
    const part = (messages: OrgThreadMessage[]): Box => ({ ...b, key: messages[0]!.id, ackId: messages[messages.length - 1]!.id, messages, asked: messages[0]!.at, ...(b.exchange ? { exchange: { ...b.exchange, messages } } : {}) });
    const first = part(b.messages.slice(0, next));
    return [{ ...first, ack: b.ack && { ...b.ack, id: first.ackId } }, bare(part(b.messages.slice(next)))];
  };
  const one = (b: Box): Box[] => {
    const words = wordsOf(b.text);
    if (!b.messages.length || !words || b.live || b.part || b.kind === 'decision') return [b];
    const its = b.messages.map((m) => byId.get(m.id)), at = its.findIndex((m) => holds(m, words));
    if (at >= 0) return upTo(b, at, words);
    const old = its.reduce((was, m, i) => (wordsOf(m?.answer?.text) === words ? i : was), -1), holder = its[old];
    if (!holder?.replies?.length && !elsewhere(b, words)) return [b];
    const r = holder && last(holder);
    if (!r) return [bare(b)];
    const { entry: _entry, seen: _seen, waits: _waits, ack, ...rest } = b;
    const answer = { text: r.text.trim() || r.ask!.trim(), at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) };
    return upTo({ ...rest, kind: r.atWork ? 'holding' : 'answer', text: answer.text, at: r.at, filed: r.atWork ? 'work' : 'reply', ack: ack && !r.atWork ? { ...ack, at: ack.at > r.at ? ack.at : r.at } : null, ...(b.exchange ? { exchange: { ...b.exchange, answer } } : {}) }, old, wordsOf(answer.text));
  };
  // The card's summary that a reply holds whole, with more: filed into it, so said there (its own words alone find their reply later: request-runs.ts withUpdatesUnder).
  const post = (t.opener as { replies?: ThreadReply[] } | null | undefined)?.replies ?? [], all = [...post, ...[...byId.values()].flatMap((m) => m.replies ?? [])];
  const inReply = (b: Box): boolean => {
    const words = b.kind === 'update' && !b.messages.length && !b.live && !served.boxes?.description ? wordsOf(b.text) : '';
    return !!words && !all.some((r) => wordsOf(r.text) === words) && all.some((r) => !isOpenerCopy(r) && within(r.text, b.text!.trim()));
  };
  const [open, earlier] = [boxes.open.filter((b) => !inReply(b)).flatMap(one), boxes.earlier.filter((b) => !inReply(b)).flatMap(one)];
  const same = open.length === boxes.open.length && earlier.length === boxes.earlier.length && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i]);
  return { boxes: same ? boxes : { ...boxes, open, earlier }, kept };
}
