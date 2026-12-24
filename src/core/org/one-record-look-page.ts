/**
 * What his page draws unread today, and what became of each of those words once the thread is read as one
 * record per message (one-record-look.ts). His rule: not pressed means not read. So nothing his card draws with
 * an Acknowledge, or as unread under another one's, may be read after, but for the few reasons named here
 * (`READ_FOR`), each with its count; anything else is a fault, and so is a thread that leaves Needs you.
 *
 * It asks the card's own rule (thread-card-boxes.ts boxesOfCard), never the reading's (thread-one-record.ts
 * unreadNow): a wrong rule there was not seen by a count that asked it (2026-12-24, 57 threads of his). The page
 * cuts a box of several messages, each with an answer of its own, and keeps an older summary in sight
 * (web request-runs.ts withOwnAnswers, withUpdatesUnder): `kept` is those two, held to the page's own code by
 * tests/web/one-record-look-page.test.ts. Ids, numbers and fixed words, NEVER a word of a thread. Pure.
 */
import { boxesOfCard, type CardBox } from './thread-card-boxes.js';
import { unreadReplyOf } from './thread-answer-facts.js';
import { cardView, type ViewMessage, type ViewThread } from './thread-view.js';
import { hisOwnAct } from './thread-requests.js';
import { EARLIER_HEADS } from './thread-reply-view.js';
import { lineOf, paragraphsOf, threadItems, validReplies, type OrgThread, type ThreadReply } from './one-record-look-parts.js';

/** Words his card draws unread: when they were written, and by which box. */
export interface DrawnUnread { text: string; at: string; kind: string }
type M = OrgThread['messages'][number];
type Box = CardBox<M & ViewMessage>;

/** The last words of the node stored under a message of his; never holding words, nor a decision he has not made. */
function storedUnder(m: M | undefined, deciding: boolean): ThreadReply | undefined {
  return validReplies((m as { replies?: unknown } | undefined)?.replies).filter((r) => r.kind !== 'working' && !(deciding && r.kind === 'ask') && (r.text.trim() || r.ask?.trim())).sort((a, b) => a.at.localeCompare(b.at)).pop();
}
const wordsOf = (r: ThreadReply): string => r.text.trim() || r.ask!.trim();

/** What the open boxes of `t`'s card draw unread. Pure. */
export function drawnUnread(t: OrgThread, shared: ReadonlySet<string>, now: number): DrawnUnread[] {
  const view = t as unknown as ViewThread<M & ViewMessage> & Parameters<typeof boxesOfCard>[0];
  const needs = t.state === 'needs' && !t.closed;
  const b = boxesOfCard(view, cardView(view, shared, { reply: true }), shared, needs ? ((t as { heldAsk?: unknown }).heldAsk ? 'after' : true) : false, now) as unknown as { decision: Box | null; open: Box[]; earlier: Box[] };
  // A key of its own, or words of the node he has not read (web thread-card-ack.ts boxUnread: a closed card's, an earlier update).
  const unread = (x: Box): boolean => !!x.ack || (x.kind !== 'decision' && (!!x.history || !!x.entry || (!!x.exchange?.answer && unreadReplyOf(x.exchange))));
  const open = b.open.filter((x) => unread(x) && !!x.text?.trim());
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  const updates = new Set([...b.open, ...b.earlier].filter((x) => x.kind === 'update').map((x) => lineOf(x.text ?? '')));
  // Of a box of several messages: each but the last with an answer of its own he has not acted on.
  const among = open.flatMap((x) => (x.messages.length < 2 || x.live ? [] : x.messages.slice(0, -1).flatMap((m) => {
    const r = storedUnder(byId.get(m.id), !!b.decision);
    return r && !r.acted && lineOf(wordsOf(r)) !== lineOf(x.text!) && !updates.has(lineOf(wordsOf(r))) ? [r] : [];
  })));
  // An older summary under the newest he has not read.
  const newest = b.open.find((x) => x.kind === 'update' && !!x.ack);
  const bare = !newest ? [] : [...b.open, ...b.earlier].filter((x) => x.messages.length > 0 && x.kind !== 'decision' && !x.text?.trim() && !x.live).flatMap((x) => x.messages.flatMap((m) => {
    const r = storedUnder(byId.get(m.id), !!b.decision);
    return r && !r.acted && r.from === 'summary' && r.at <= newest.at ? [r] : [];
  }));
  return [...open.map((x) => ({ text: x.text!, at: x.at, kind: x.kind as string })), ...[...among, ...bare].filter((r, i, all) => all.indexOf(r) === i).map((r) => ({ text: wordsOf(r), at: r.at, kind: 'kept' }))];
}

/** Why words his card drew unread are to be read in no message after: all there is. */
export const READ_FOR = {
  pressed: 'he pressed on these very words himself',
  decision: 'the decision that waits on him says them',
  post: 'moved to the Description, or in the title, with the message of their write unread',
  closed: 'he closed the thread himself',
  again: 'said before in a message he has read, and what is new in them is unread',
} as const;
export const UNREAD_THEN_READ = 'unread on his card, read after';
export const LEFT_NEEDS_YOU = 'left Needs you with no act of his';

/** Of what his card `drawn` unread, how many are read in `after`, the thread as it is read now, each by its reason (`READ_FOR`, else UNREAD_THEN_READ). Pure. */
export function readSince(drawn: readonly DrawnUnread[], after: OrgThread): Record<string, number> {
  const out: Record<string, number> = {};
  if (!drawn.length) return out;
  const items = threadItems(after).filter((x) => x.reply);
  const line = (w: string): string => lineOf(w).replace(/\s*\u2026$/, '');
  const text = (xs: typeof items): string[] => xs.map((x) => lineOf(`${x.reply!.text}\n${x.reply!.ask ?? ''}`));
  const open = text(items.filter((x) => !x.reply!.acted && !x.item.decision));
  const decides = threadItems(after).some((x) => x.item.decision);
  const asked = decides ? [...text(items.filter((x) => x.item.decision)), ...[after.ask, after.title, after.description, after.reply, (after as { heldAsk?: { ask?: string } }).heldAsk?.ask].map((w) => lineOf(w ?? ''))] : [];
  const beside = open.length ? [lineOf(after.description ?? ''), lineOf(after.title ?? '')] : [];
  const pressed = text(items.filter((x) => hisOwnAct(x.reply!.acted?.how)));
  const all = text(items);
  const holds = (xs: readonly string[], w: string): boolean => xs.some((x) => x.includes(w));
  for (const u of drawn) {
    // The head above an older note is no word of either.
    const parts = u.text.split(EARLIER_HEADS).flatMap((w) => paragraphsOf(w)).map(line).filter(Boolean);
    if (parts.every((p) => holds(open, p))) continue;
    const by = (...xs: Array<readonly string[]>): boolean => parts.every((p) => xs.some((x) => holds(x, p)));
    const why = after.closed?.by === 'human' ? READ_FOR.closed : by(open, asked) ? READ_FOR.decision : by(open, beside) ? READ_FOR.post : by(open, asked, beside, pressed) ? READ_FOR.pressed
      : by(open, asked, beside, pressed, all) && parts.some((p) => holds(open, p)) ? READ_FOR.again : UNREAD_THEN_READ;
    out[why] = (out[why] ?? 0) + 1;
  }
  return out;
}
