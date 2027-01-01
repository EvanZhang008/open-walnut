/**
 * The emoji a turn put on his messages (lib/card-react.ts), written at the turn's end beside its other lines (reply-card.ts).
 *
 * On which message: the one the line names (continues="#57"; request="#57", his newest of that matter), else his newest one the turn read (inReplyTurn: on a turn that
 * cannot tell, none), on the thread the line names or, with none named, wherever that message stands. Words he has only in the
 * chat are on no thread: there the history parse draws it (history-reactions.ts).
 *
 * It adds no reply, so nothing is his to read, and it moves no state. Where the turn ended on the emoji alone and its line does
 * not say the work goes on, the agent has said that his words ask for nothing more: the message holds that in the mark every
 * reader already knows (ThreadMessage.asksNothing), or his card would wait on an answer nobody owes him. What he asks and is
 * still owed is said by the line (owed="yes"), never guessed from his words.
 */
import { log } from '../../logging/index.js';
import type { CardReact } from '../../lib/card-react.js';
import { hasCardLine, reactsIn } from '../../lib/card-tag.js';
import { turnAnswerParts } from '../sessions/turn-answer.js';
import { SAME_END_MS } from '../sessions/turn-ends.js';
import { readableWords, withoutReceiptWords } from '../../lib/card-receipt.js';
import { inReplyTurn, type ReplyTurn } from './thread-question.js';
import { personsReply } from './thread-answer-facts.js';
import { Edit } from './thread-requests-edit.js';
import { isPointerThread } from './thread-requests.js';
import { requestAt } from './thread-requests-said.js';
import { requestNamed } from './request-place.js';
import { askedKey } from './request-titles.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';
import { unansweredOf } from './thread-status5.js';

type Saw = (t: OrgThread, m: ThreadMessage) => boolean;
export interface TurnReacts { reacts: readonly CardReact[]; turn: ReplyTurn | undefined; saw: Saw; at: string; by: string; /** The turn left him no words. */ alone: boolean; /** The turn said words under <walnut-answer> that are on no card: an emoji with no state ends no wait, for its agent says itself that there is an answer. */ answer?: boolean; }

/** The words of `reply` he has to read: none of those above an emoji with no state (lib/card-receipt.ts). */
const wordsOf = (reply: string): string => readableWords(withoutReceiptWords(reply).text);
/** A reply that is only an emoji for him: no words, whatever other lines it holds. Pure. */
export function reactsOnly(reply: string | undefined): boolean {
  return !!reply && reactsIn(reply).length > 0 && !wordsOf(reply);
}

/** The one of `ms` he wrote last that the turn read; none of the turn's: the last one the agent saw at all, for a line that names their Request. Pure. */
function newestRead(t: OrgThread, ms: readonly ThreadMessage[], x: Pick<TurnReacts, 'turn' | 'saw'>, named: boolean): ThreadMessage | undefined {
  const his = ms.filter((m) => personsReply(m) && x.saw(t, m)), read = his.filter((m) => inReplyTurn(m, x.turn));
  return (read.length || !named ? read : his).reduce<ThreadMessage | undefined>((a, m) => (!a || m.at >= a.at ? m : a), undefined);
}

/** Which of his messages on `t` a number is for: continues="#57", that one and those sent with it; request="#57", any of the matter it is in (request-place.ts). None named: undefined. Pure. */
function among(t: OrgThread, r: CardReact): ((m: ThreadMessage) => boolean) | undefined {
  if (r.ids) { const ids = new Set(r.ids); return (m) => ids.has(m.id); }
  const n = r.no ?? r.request;
  if (n === undefined) return undefined;
  const ids = r.no === undefined ? new Set(requestNamed(t, n)?.ids) : undefined, key = requestAt(new Edit(t), n)?.key;
  return (m) => (!!key && askedKey(m) === key) || !!ids?.has(m.id);
}

/**
 * Where `r` goes: the thread and his message, or null. A number is a Request (its messages share one, thread-requests-write.ts):
 * the newest of it the turn read. With no thread named, a thread that has a Request of that number comes before one where the
 * number is only a message's place. Pure.
 */
function placeOf(file: ThreadsFile, r: CardReact, x: Pick<TurnReacts, 'turn' | 'saw'>): { t: OrgThread; m: ThreadMessage } | null {
  const id = r.thread ? threadIdNow(file, r.thread) : undefined;
  let best: { t: OrgThread; m: ThreadMessage; place: boolean } | null = null;
  for (const t of file.threads) {
    if ((id && t.id !== id) || isPointerThread(t) || t.movedTo) continue;
    const n = r.no ?? r.request, on = n === undefined ? undefined : requestAt(new Edit(t), n), of = r.ids ? among(t, r) : on && among(t, r);
    if ((n !== undefined || r.ids) && !of) continue;
    const m = newestRead(t, of ? t.messages.filter((y) => of(y)) : t.messages, x, !!of), place = !!on?.meant;
    if (m && (!best || (best.place && !place) || (best.place === place && m.at > best.m.at))) best = { t, m, place };
  }
  return best;
}

/** The threads whose newest message of his `reacts` answer, of `owed` (each with the message a line is owed for): the Stop check asks no line for them (reply-card-stop.ts). Pure. */
export function reactedOwed(file: ThreadsFile, reacts: readonly CardReact[], owed: ReadonlyArray<{ t: OrgThread; m: ThreadMessage }>): Set<string> {
  const out = new Set<string>();
  for (const r of reacts) {
    const id = r.thread ? threadIdNow(file, r.thread) : undefined;
    const left = owed.filter((o) => (!id || o.t.id === id) && (among(o.t, r)?.(o.m) ?? true));
    const last = left.reduce<(typeof left)[number] | undefined>((a, o) => (!a || o.m.at > a.m.at ? o : a), undefined);
    if (last) out.add(last.t.id);
  }
  return out;
}

/**
 * `t` as it stood before messages that ask for nothing made it the agent's turn (ThreadMessage.cardWas): done, or put aside until its time, when
 * that is still to come. As it is while another message of his waits there, or where its state was said anew since. Pure.
 */
function asItStood(t: OrgThread, at: string): OrgThread {
  const first = t.messages.find((m) => m.cardWas), was = first?.cardWas;
  // A line that left it at work as it was says so by the time of its latest words.
  if (!was || t.closed || t.state !== 'working' || (t.latest_at ?? '') > first!.at) return t;
  const snoozed = was.snoozed && was.snoozed.until > at ? { snoozed: was.snoozed } : {}, messages = t.messages.map(({ cardWas: _w, ...m }) => m);
  const back: OrgThread = { ...t, state: was.state === 'pending' && was.snoozed && !snoozed.snoozed ? 'working' : was.state, ...snoozed, messages };
  return unansweredOf({ ...back, state: 'answered' } as never).length ? t : back;
}

/**
 * `file` with the turn's emoji on his messages, the threads that changed, and those where the emoji of a turn of no words settled nothing
 * while messages of his there still wait (`idle`, with them), or ended his wait (`settled`), for the agent to be told. Pure.
 */
export function withReactions(file: ThreadsFile, x: TurnReacts): { file: ThreadsFile; changed: string[]; settled: string[]; idle: Array<{ thread: string; waits: string[] }> } {
  let now = file;
  const changed = new Set<string>(), quieted = new Set<string>(), idle = new Map<string, string[]>();
  for (const r of x.reacts) {
    const at = placeOf(now, r, x);
    const t = at?.t ?? (r.thread ? now.threads.find((y) => y.id === threadIdNow(now, r.thread!)) : undefined);
    // His messages there that still wait (the card's one judge), the agent saw.
    const waiting = t && !t.closed ? new Set(unansweredOf(t as never).filter((id) => { const m = t.messages.find((y) => y.id === id); return !!m && x.saw(t, m); })) : new Set<string>();
    if (!at) { if (t && waiting.size && x.alone && !r.open) idle.set(t.id, [...waiting]); continue; }
    // Said of all he wrote there that this turn read: two lines in a row get one emoji, on the newer, and neither waits on. A line that
    // names his messages by id says it of each of them, read in this turn or before, and of no other.
    const of = among(at.t, r);
    // An emoji with no state says all there is to say of his message, whatever else the turn told him but words it marked as an answer.
    const says = (x.alone || !!r.receipt) && !r.open, quiet = says && !x.answer;
    const settles = (m: ThreadMessage) => quiet && !m.answer && m.asksNothing === undefined && personsReply(m) && x.saw(at.t, m)
      && (r.ids ? r.ids.includes(m.id) : m === at.m || ((of?.(m) ?? true) && inReplyTurn(m, x.turn)));
    const settled = at.t.messages.filter(settles);
    const left = [...waiting].filter((id) => !settled.some((m) => m.id === id));
    if (!settled.length && left.length && says) idle.set(at.t.id, left);
    const same = at.m.reactions?.at(-1)?.emoji === r.emoji;
    if (same && !settled.length) continue;
    const next = (m: ThreadMessage): ThreadMessage => ({ ...m, ...(m === at.m && !same ? { reactions: [{ emoji: r.emoji, at: x.at }] } : {}), ...(settles(m) ? { asksNothing: { by: x.by, at: x.at } } : {}) });
    const kept: OrgThread = { ...at.t, messages: at.t.messages.map((m) => (m === at.m || settles(m) ? next(m) : m)) };
    now = { ...now, threads: now.threads.map((y) => (y === at.t ? (settled.length ? asItStood(kept, x.at) : kept) : y)) };
    changed.add(at.t.id);
    if (settled.length) quieted.add(at.t.id);
  }
  return { file: now, changed: [...changed], settled: [...quieted], idle: [...idle].map(([thread, waits]) => ({ thread, waits })) };
}

/** Write them. Answers the threads that changed, and where an emoji settled nothing that waits (withReactions `idle`). */
export async function writeReactions(taskId: string, x: TurnReacts): Promise<{ changed: string[]; settled: string[]; idle: Array<{ thread: string; waits: string[] }> }> {
  const { writeThreadsFor } = await import('./threads-store.js');
  const got = await writeThreadsFor(taskId, (cur) => {
    const w = withReactions(cur, x);
    return { file: w.file, out: { changed: w.changed, settled: w.settled, idle: w.idle }, ...(w.changed.length ? { changed: { kind: 'updated' as const, threadId: w.changed[0]! } } : {}) };
  });
  log.task.info('reply card lines: an emoji on his message', { taskId, reacts: x.reacts.length, threads: got.changed, idle: got.idle.length, alone: x.alone });
  return got;
}

/** What a turn left him: `only`, an emoji and nothing to read (words above an emoji with no state are none: lib/card-receipt.ts); `owed`, its line says his question still waits; `words`, something to read. */
export interface TurnLeft { only: boolean; owed: boolean; words: boolean }
/** Pure. */
export function turnLeft(d: { result?: unknown; answerBefore?: unknown; replies?: readonly string[] }): TurnLeft {
  // What the turn told him: its last message, and the replies a Stop hook's note sent it on past (sessions/turn-answer.ts). A line
  // between tool calls is neither, unless it carries words for a card.
  const words = turnAnswerParts(d).some((p) => !!wordsOf(p)) || (d.replies ?? []).some((p) => hasCardLine(p) && !!wordsOf(p));
  const reacts = [...new Set([...(d.replies ?? []), ...turnAnswerParts(d)])].flatMap((p) => reactsIn(p));
  const only = !words && reacts.length > 0;
  return { only, owed: only && !!reacts.at(-1)!.open, words };
}

const SESSIONS_MAX = 2000;
/** By session, the turn that ended last: what it left him, and the times its end was noted by (one end is often heard twice, the second time with no words). */
const left = new Map<string, TurnLeft & { ends: number[] }>();
/**
 * The turn of `sessionId` that ended then (`at`; `bound`: the time its lines are dated by) left him this: read by its lines'
 * write and by the status question asked right after. An end with no message at all right behind another is that one heard
 * again (a result, then the session going idle), and says nothing of its own.
 */
export function noteTurnLeft(sessionId: string, at: number, bound: number, d: Parameters<typeof turnLeft>[0]): TurnLeft {
  const was = left.get(sessionId), silent = !turnAnswerParts(d).length && !d.replies?.length;
  if (was && silent && at - was.ends.at(-1)! < SAME_END_MS) { was.ends.push(bound, at); return was; }
  const now = { ends: [bound, at], ...turnLeft(d) };
  left.delete(sessionId);
  left.set(sessionId, now);
  if (left.size > SESSIONS_MAX) left.delete(left.keys().next().value!);
  return now;
}
/** What that very turn left him, or undefined when this is not the turn noted last (a restart, an older end). */
export function turnLeftAt(sessionId: string, atMs: number): TurnLeft | undefined {
  const l = left.get(sessionId);
  return l?.ends.includes(atMs) ? l : undefined;
}
