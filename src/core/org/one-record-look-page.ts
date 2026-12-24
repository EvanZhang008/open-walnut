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
import { correctedIn, lineOf, paragraphsOf, threadItems, validReplies, type OrgThread, type ThreadReply } from './one-record-look-parts.js';

/** Words his card draws unread: when they were written, and by which box. */
export interface DrawnUnread { text: string; at: string; kind: string; /** His message its box is under, the last of several. */ on?: string }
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
  return [...open.map((x) => ({ text: x.text!, at: x.at, kind: x.kind as string, ...(x.messages.length ? { on: x.messages[x.messages.length - 1]!.id } : {}) })), ...[...among, ...bare].filter((r, i, all) => all.indexOf(r) === i).map((r) => ({ text: wordsOf(r), at: r.at, kind: 'kept' }))];
}

/** Why words his card drew unread are to be read in no message after: all there is. */
export const READ_FOR = {
  pressed: 'he pressed on these very words himself',
  decision: 'the decision that waits on him says them',
  post: 'moved to the Description, or in the title, with the message of their write unread',
  closed: 'he closed the thread himself',
  again: 'said before in a message he has read, and what is new in them is unread',
  working: 'marked working: shown whole, and asks nothing of him',
} as const;
export const UNREAD_THEN_READ = 'unread on his card, read after';
export const LEFT_NEEDS_YOU = 'left Needs you with no act of his';

/** One text his card drew unread that he has read after: its box and time, why, and of a press of his what it was, when and on which stored words. Ids, times and fixed words. */
export interface ReadAfter {
  why: string; box: string; at: string; on?: string;
  /** His old mark on that box: none, older than the words, or after them. */
  mark?: string;
  press?: { how: string; at: string; reply?: string; under?: string; wordsAt: string; words: 'the same' | 'a longer text with them' };
  /** The messages that say them now, when no reason is known. */
  now?: string[];
}
interface Stored { r: ThreadReply; under?: string }
const storedIn = (t: OrgThread): Stored[] => [...validReplies((t.opener as { replies?: unknown } | undefined)?.replies).map((r) => ({ r })), ...t.messages.flatMap((m) => validReplies((m as { replies?: unknown }).replies).map((r) => ({ r, under: m.id })))];

/** His old mark on what `u`'s box drew. */
function markOf(u: DrawnUnread, was: OrgThread): string {
  const t = was as OrgThread & { entriesRead?: { description?: string } };
  const m = t.messages.find((x) => x.id === u.on) as { readAt?: string } | undefined;
  const at = m ? m.readAt : t.entriesRead?.description;
  return !at ? 'none' : at < u.at ? 'older than the words' : 'after the words';
}

/** Of what his card `drawn` unread in `was`, what is read in `after`, the thread as it is read now, each with its reason (`READ_FOR`, else UNREAD_THEN_READ). Pure. */
export function readAfter(drawn: readonly DrawnUnread[], after: OrgThread, was: OrgThread = after): ReadAfter[] {
  if (!drawn.length) return [];
  const all = threadItems(after);
  const items = all.filter((x) => x.reply);
  const line = (w: string): string => lineOf(w).replace(/\s*\u2026$/, '');
  const text = (xs: typeof items): string[] => xs.map((x) => lineOf(`${x.reply!.text}\n${x.reply!.ask ?? ''}`));
  const open = text(items.filter((x) => !x.reply!.acted && !x.item.decision && x.reply!.kind !== 'working'));
  const working = text(items.filter((x) => x.reply!.kind === 'working'));
  const decides = all.some((x) => x.item.decision);
  const asked = decides ? [...text(items.filter((x) => x.item.decision)), ...[after.ask, after.title, after.description, after.reply, (after as { heldAsk?: { ask?: string } }).heldAsk?.ask].map((w) => lineOf(w ?? ''))] : [];
  const beside = open.length ? [lineOf(after.description ?? ''), lineOf(after.title ?? '')] : [];
  const said = text(items);
  const presses = storedIn(was).filter((x) => hisOwnAct(x.r.acted?.how)).map((x) => ({ ...x, line: lineOf(`${x.r.text}\n${x.r.ask ?? ''}`) }));
  const holds = (xs: readonly string[], w: string): boolean => xs.some((x) => x.includes(w));
  return drawn.flatMap((u): ReadAfter[] => {
    // The head above an older note is no word of either.
    const parts = u.text.split(EARLIER_HEADS).flatMap((w) => paragraphsOf(w)).map(line).filter(Boolean);
    if (parts.every((p) => holds(open, p))) return [];
    const by = (...xs: Array<readonly string[]>): boolean => parts.every((p) => xs.some((x) => holds(x, p)));
    const mine = presses.filter((x) => x.r.acted!.at >= u.at && parts.some((p) => x.line.includes(p)));
    const pressed = mine.map((x) => x.line);
    const why = after.closed?.by === 'human' ? READ_FOR.closed : by(open, asked) ? READ_FOR.decision : by(open, beside) ? READ_FOR.post : by(open, asked, beside, working) ? READ_FOR.working : by(open, asked, beside, pressed) ? READ_FOR.pressed
      : by(open, asked, beside, pressed, said) && parts.some((p) => holds(open, p)) ? READ_FOR.again : UNREAD_THEN_READ;
    const own: ReadAfter = { why, box: u.kind, at: u.at, ...(u.on ? { on: u.on } : {}) };
    if (why === READ_FOR.pressed) {
      const x = [...mine].sort((a, b) => Number(b.line === line(u.text)) - Number(a.line === line(u.text)) || b.r.acted!.at.localeCompare(a.r.acted!.at))[0]!;
      return [{ ...own, mark: markOf(u, was), press: { how: x.r.acted!.how, at: x.r.acted!.at, ...(x.r.id ? { reply: x.r.id } : {}), ...(x.under ? { under: x.under } : {}), wordsAt: x.r.at, words: x.line === line(u.text) ? 'the same' : 'a longer text with them' } }];
    }
    if (why !== UNREAD_THEN_READ) return [own];
    const size = (n: number): string => `to ${[200, 1000, 4000].find((x) => n <= x) ?? 'more'}`;
    const near = (xs: typeof items) => xs.filter((x) => parts.some((p) => lineOf(`${x.reply!.text}\n${x.reply!.ask ?? ''}`).includes(p))).map((x) => `${x.reply!.id ?? x.reply!.name}: ${x.reply!.kind} from ${x.reply!.from}, ${x.reply!.acted ? `${x.reply!.acted.how} ${x.reply!.acted.at}` : 'unread'}, ${x.reply!.at === u.at ? 'same time' : x.reply!.at > u.at ? 'later' : 'earlier'}, says ${parts.filter((p) => lineOf(x.reply!.text).includes(p)).length} of ${parts.length}`);
    return [{ ...own, mark: markOf(u, was), now: [`${parts.length} paragraphs, ${size(u.text.length)}`, ...near(items)].slice(0, 6) }];
  });
}
/** How many of each reason (`readAfter`). Pure. */
export function readSince(drawn: readonly DrawnUnread[], after: OrgThread, was: OrgThread = after): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of readAfter(drawn, after, was)) out[x.why] = (out[x.why] ?? 0) + 1;
  return out;
}

/** A mark set this soon after the words is the write's own, never his reading of them. */
const WRITE_MS = 2000;
/** Texts of `t` with a read mark of the moment they were written, by their kind. Pure. */
export function readAtWrite(t: OrgThread): Record<string, number> {
  const out: Record<string, number> = {};
  const near = (a: string | undefined, b: string): boolean => !!a && Math.abs(Date.parse(a) - Date.parse(b)) <= WRITE_MS;
  for (const m of t.messages) {
    const { answer: a, readAt } = m as { answer?: { at: string; interim?: boolean }; readAt?: string };
    if (a && near(readAt, a.at)) out[a.interim ? 'working' : 'answer'] = (out[a.interim ? 'working' : 'answer'] ?? 0) + 1;
  }
  for (const { r } of storedIn(t)) if (r.from !== 'opener' && !hisOwnAct(r.acted?.how) && near(r.acted?.at, r.at)) { const k = `stored ${r.kind}`; out[k] = (out[k] ?? 0) + 1; }
  return out;
}
/** Stored words of the node in no box of today's card, in sight or behind Load earlier (the page draws some of them under his message: request-more-answers.ts). Pure. */
export function inNoBox(t: OrgThread, shared: ReadonlySet<string>, now: number): number {
  const view = t as unknown as ViewThread<M & ViewMessage> & Parameters<typeof boxesOfCard>[0];
  const needs = t.state === 'needs' && !t.closed;
  const b = boxesOfCard(view, cardView(view, shared, { reply: true }), shared, needs ? ((t as { heldAsk?: unknown }).heldAsk ? 'after' : true) : false, now) as unknown as { decision: Box | null; open: Box[]; earlier: Box[] };
  const drawn = [...(b.decision ? [b.decision] : []), ...b.open, ...b.earlier].map((x) => lineOf(x.text ?? '')).concat(lineOf(t.description ?? ''), lineOf(t.ask ?? ''));
  return storedIn(t).filter(({ r }) => r.from !== 'opener' && r.text.trim() && !drawn.some((w) => w.includes(lineOf(r.text)))).length;
}
/** Replies the node corrected since: today's page draws none of them, and each is a message of its own after, read. Pure. */
export const corrected = (t: OrgThread): number => correctedIn([t.opener as never, ...t.messages as never[]]).size;

/** The first post is a question he answered, by a choice or a message of his before it ended, and his card still draws it unread. Pure. */
export function answeredPostUnread(t: OrgThread, drawn: readonly DrawnUnread[]): boolean {
  const o = t.opener as { at: string; text?: string; replies?: unknown } | undefined;
  const end = o && validReplies(o.replies).find((r) => r.kind === 'ask' && r.at === o.at)?.acted;
  if (!o || !end || !(end.how === 'choice' || t.messages.some((m) => m.at >= o.at && m.at <= end.at))) return false;
  return drawn.some((u) => u.kind === 'opener' || (!!o.text && lineOf(u.text) === lineOf(o.text)));
}
