/**
 * The agent's word that his chat message goes on from its last answer (a card line's seen="yes";
 * 2026-12-24, the user: he had replied, and the answer he replied to was still his to acknowledge).
 *
 * What he types in the chat reads nothing by itself (threads-model.ts readsNothingNow, 2026-12-03: every
 * follow-up's answer must be read, not only the last), for Walnut cannot tell whether it is about the
 * card. The agent can, so its word makes one message a receipt for one answer, when all of these hold:
 *
 *   - the message is his own, typed in the chat, on this thread, in the turn that says so;
 *   - it came after the answer was filed (`filed_after` else), so three questions typed before any answer came leave three answers
 *     to read. How long after plays no part: whether he read it is the agent's word (2026-12-29);
 *   - the answer is the last one before it, and the card's summary with it where that was written after the answer. An earlier one
 *     he never opened stays his to read;
 *   - it holds no words only he may read (heldNamedOf), and he has not marked it unread himself: his own mark stands;
 *   - it is of the Request his message is in. Where the agent's line opens another Request for his message, or names only
 *     others, he left that answer for another matter, and it stays his to read (`ofAnother`).
 *
 * A decision that waits on him there, wherever it came from (the thread's own, the task's report, a letter, a Board
 * choice), is a message of its own: it is passed over, so it is neither read nor answered, and it holds back no other
 * (thread-decision-waits.ts; 2026-12-26: his words on an answer left it unread, for the task's report asked something
 * else on that card). Only when nothing but the decision is what he went on from is the mark refused for it (`decides`).
 *
 * It is read on both records, the read marks and the reply's own act (`reply`), at the time of his message.
 * It closes nothing: what he just wrote has no answer yet. Anything else leaves the thread as it was, and
 * the session is told once why (reply-card-told.ts `seen`). A message typed on the card is a receipt already.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { wroteSinceAnswer } from '../sessions/status-threads.js';
import { closesNow } from './reply-card-decision.js';
import { turnMessages } from './reply-part.js';
import type { ReplyTurn } from './thread-question.js';
import { personsReply } from './thread-answer-facts.js';
import { readsOneBox } from './reads-nothing.js';
import { isTold, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { waitingDecisions, type WaitingDecisions } from './thread-decision-waits.js';
import { drawnRequests, FIRST_POST } from './request-groups.js';
import { withRequestWords, type RequestWords } from './request-words-write.js';
import { askedKey } from './request-titles.js';
import { requestAt } from './thread-requests-said.js';
import { status5Of, type Status5Thread } from './thread-status5.js';
import { pressOlder } from './thread-sweep-batch.js';
import { sweepUnseen } from './thread-sweep.js';
import { exchangesOf, nodeShared, seenFrom } from './thread-view.js';
import { heldNamedOf, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { sameWords, replyOfBox, wordsOf } from './thread-keep-one.js';
import { SUMMARY_KEY } from './thread-status5.js';

/** Why the mark was left off. */
export type GoesOnRefusal = 'not_his' | 'filed_after' | 'decides' | 'his_to_read' | 'he_marked' | 'other_request';

/**
 * A thread, and the message of his (of this turn) the agent says goes on from its last answer; none: he wrote nothing there this turn.
 * `lines`: what the turn's lines there say of his Requests, which is written after this.
 */
export interface GoesOnAsk { thread: string; his?: string; lines?: readonly RequestWords[] }

/** The newest of his messages `turn` holds that the agent's word can make a receipt: his own, typed in the chat. Pure. */
export const chatWordOf = (turn: readonly ThreadMessage[]): ThreadMessage | undefined =>
  turn.filter((m) => m.via === 'chat' && personsReply(m) && !readsOneBox(m)).at(-1);

/** The threads whose line says his words this turn go on from their last answer, each with his chat message there (`saw`: the messages the reply saw). One he typed on the card reads it already (wroteSinceAnswer). Pure. */
export function goesOnAsks(file: ThreadsFile, cards: readonly CardTag[], x: { turn?: ReplyTurn; newer?: ReadonlySet<string> }, saw: (t: OrgThread, m: ThreadMessage) => boolean): GoesOnAsk[] {
  return cards.flatMap((c) => {
    const t = c.seen && c.state && !c.merge && !closesNow(c) ? file.threads.find((y) => y.id === c.thread) : undefined;
    if (!t || t.closed || x.newer?.has(t.id) || wroteSinceAnswer(file, t)) return [];
    const turn = turnMessages(t, x.turn, (m) => saw(t, m));
    const his = chatWordOf(turn);
    return !his && turn.length ? [] : [{ thread: t.id, ...(his ? { his: his.id } : {}), lines: [...(c.also ?? []), c] }];
  });
}

const repliesOf = (t: OrgThread): ThreadReply[] => { const e = new Edit(t); return e.keys().flatMap((k) => e.head(k)?.replies() ?? []); };

/** The replies `next` reads that `t` did not, marked as read by his reply. Pure. */
function byHisReply(t: OrgThread, next: OrgThread): OrgThread {
  const e = new Edit(next), was = new Edit(t);
  for (const key of e.keys()) {
    const head = e.head(key);
    const replies = head?.replies();
    const before = new Set((was.head(key)?.replies() ?? []).filter((r) => r.acted).map((r) => r.name));
    if (!head || !replies?.some((r) => r.acted && !before.has(r.name))) continue;
    head.set({ replies: replies.map((r) => (r.acted && !before.has(r.name) ? { ...r, acted: { at: r.acted.at, how: 'reply' as const } } : r)) });
  }
  return e.changed ? e.t : next;
}

/** The page's own word for the message `r`. */
const statusOfReply = (t: OrgThread, r: ThreadReply, now: number): string | undefined => (r.id ? status5Of(t as unknown as Status5Thread, now).messages[r.id] : undefined);

/** `t` with the message `r` read by his words of `at`. */
function replyRead(t: OrgThread, r: ThreadReply, at: string): OrgThread {
  const e = new Edit(t);
  for (const key of e.keys()) {
    const head = e.head(key)!;
    if (head.replies().some((x) => x.id === r.id)) head.set({ replies: head.replies().map((x) => (x.id === r.id ? { ...x, acted: { at, how: 'reply' as const } } : x)) });
  }
  return e.t;
}

/** What the node said on `t` by `at` other than the decisions `d`, each with its time: its replies ("on it" is none), and the answers under his messages. A question these very words answered goes with the decisions. Pure. */
function saidBy(t: OrgThread, all: readonly ThreadReply[], d: WaitingDecisions, at: string): Array<{ at: string; text: string }> {
  return [
    ...all.filter((r) => !isTold(r) && r.at <= at && !d.is(r) && !(r.kind === 'ask' && r.acted?.at === at)),
    ...exchangesOf(t).flatMap((x) => (x.answer && x.answer.at <= at && !d.says(x.messages[0]!.id, x.answer.at, x.answer.text) ? [x.answer] : [])),
  ];
}

/** The answers `next` reads that `t` did not, each with the message it stands under. Pure. */
function readIn(t: OrgThread, next: OrgThread): Array<{ r: ThreadReply; under: string }> {
  const was = new Edit(t), e = new Edit(next);
  return was.keys().flatMap((key) => {
    const head = was.head(key), acted = new Set((e.head(key)?.replies() ?? []).filter((r) => r.acted).map((r) => r.name));
    return (head?.replies() ?? []).filter((r) => !r.acted && acted.has(r.name)).map((r) => ({ r, under: was.msgs[head!.home(r)]?.id ?? FIRST_POST }));
  });
}

/** The numbers a line names Requests by. */
const numbersOf = (c: RequestWords): number[] => [...(c.continues ?? []), ...(c.same ?? []), ...(c.follows ?? []), ...(c.replaces ? [c.replaces.req] : []), ...(typeof c.request === 'number' ? [c.request] : [])];

/**
 * Whether his message `h` is of another Request than the answer known by `ids`, the first that is in one: it is in one with a title, as the turn's lines leave it, or
 * each of those lines names others by their numbers, neither his nor the answer's. Words of his with no title yet, on a line that names none, are of no other. Pure.
 */
function ofAnother(t: OrgThread, h: ThreadMessage, lines: readonly RequestWords[], ids: readonly string[]): boolean {
  const now = lines.reduce((x, c) => withRequestWords(x, c, (_t, m) => m.at <= h.at, () => new Map()).t, t), e = new Edit(now);
  const all = drawnRequests(now as unknown as Parameters<typeof drawnRequests>[0]), of = (id: string) => all.find((g) => g.ids.includes(id)), its = ids.map(of).find((g) => g);
  const his = of(h.id);
  const names = (n: number): boolean => { const key = requestAt(e, n)?.key; const g = key && of(e.msgs.find((m) => askedKey(m) === key)?.id ?? FIRST_POST); return !!g && (g === its || g === his); };
  return (!!his?.n && his !== its) || (lines.length > 0 && lines.every((c) => numbersOf(c).length > 0 && !numbersOf(c).some(names)));
}

/** `t` with its last answer before his message `his` read by it; the same `t` when that answer is read already. Pure. */
export function goesOnFrom(t: OrgThread, his: string | undefined, by: ThreadWriter, shared: ReadonlySet<string>, now: number, lines: readonly RequestWords[] = []): OrgThread | { why: GoesOnRefusal } {
  const h = his === undefined ? undefined : t.messages.find((m) => m.id === his);
  const waits = waitingDecisions(t, h?.at);
  const unread = sweepUnseen(t, now, shared).filter((x) => !waits.says(x.id, x.at, wordsOf(t, x)));
  if (!h || !chatWordOf([h])) return unread.length ? { why: 'not_his' } : t;
  const all = repliesOf(t), said = saidBy(t, all, waits, h.at);
  // Nothing to read: said so only when what he went on from is a decision, asked after everything else the node said there.
  const none = (): OrgThread | { why: GoesOnRefusal } => {
    const byThis = t.messages.some((m) => m.readAt === h.at) || all.some((r) => r.acted?.at === h.at);
    return !byThis && waits.asked.some((a) => a <= h.at && said.every((r) => r.at <= a)) ? { why: 'decides' } : t;
  };
  // What the mark would read is looked at once, whichever way it is found.
  const allowed = (next: OrgThread, box?: string): OrgThread | { why: GoesOnRefusal } => {
    const read = readIn(t, next);
    if (read.some((x) => x.r.unread?.by === 'human')) return { why: 'he_marked' };
    // An answer an agent opened a Request with is in that one; any other is in the one of the message it stands under.
    const of = read.length ? read.map((x) => [x.r.id, x.under]) : [[undefined, box]];
    return of.some((ids) => ofAnother(t, h, lines, ids.filter((id) => id !== undefined))) ? { why: 'other_request' } : next;
  };
  // The last thing said before it may be a message alone, in no box of the card: an answer whose question is put otherwise since (ask-wordings.ts).
  const spoke = all.filter((r) => !isTold(r) && r.at <= h.at && !waits.is(r)).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (spoke && spoke.kind !== 'ask' && !said.some((r) => r.at > spoke.at) && !unread.some((x) => x.at <= h.at && sameWords(spoke.text, wordsOf(t, x))) && statusOfReply(t, spoke, now) === 'read') {
    return seenFrom(spoke) > h.at ? { why: 'filed_after' } : allowed(replyRead(t, spoke, h.at));
  }
  const before = unread.filter((x) => x.at <= h.at).sort((a, b) => a.at.localeCompare(b.at)), u = before.at(-1);
  if (!u) return none();
  // He read the last thing said before it: the unread one is an earlier one, still his to read.
  const last = (x: typeof u, but: string[] = []): boolean => !said.some((r) => r.at > x.at && ![wordsOf(t, x), ...but].some((w) => sameWords(r.text, w)));
  if (!last(u)) return none();
  const filedAfter = (x: typeof u): boolean => {
    const its = exchangesOf(t).find((e) => e.messages.some((m) => m.id === x.id))?.answer;
    return seenFrom(its ?? replyOfBox(all, x, wordsOf(t, x)) ?? { at: x.at }) > h.at;
  };
  if (filedAfter(u)) return { why: 'filed_after' };
  const held = (x: typeof u): boolean => heldNamedOf(t, { ack_answers: [x] }, by).length > 0;
  if (held(u)) return { why: 'his_to_read' };
  // The card's summary, written after the last answer: he goes on from both.
  const answer = u.id === SUMMARY_KEY ? before.at(-2) : undefined, both = answer && last(answer, [wordsOf(t, u)]) && !filedAfter(answer) && !held(answer) ? [answer, u] : [u];
  const next = pressOlder(t, both, h.at, shared, by);
  return next === t ? t : allowed(byHisReply(t, next), u.id);
}

/** `goesOnFrom` for each thread asked, in the node's file. Pure. */
export function goesOnIn(file: ThreadsFile, asks: readonly GoesOnAsk[], by: ThreadWriter, now: number): { file: ThreadsFile; read: string[]; refused: Array<{ thread: string; why: GoesOnRefusal }> } {
  const shared = nodeShared(file.threads);
  const next = new Map<string, OrgThread>();
  const refused: Array<{ thread: string; why: GoesOnRefusal }> = [];
  for (const a of asks) {
    const t = file.threads.find((x) => x.id === a.thread);
    if (!t || t.closed) continue;
    const r = goesOnFrom(t, a.his, by, shared, now, a.lines);
    if ('why' in r) refused.push({ thread: a.thread, why: r.why });
    else if (r !== t) next.set(t.id, r);
  }
  return { file: next.size ? { ...file, threads: file.threads.map((t) => next.get(t.id) ?? t) } : file, read: [...next.keys()], refused };
}

/** Write it on `taskId`'s threads; answers what was left off, and why. */
export async function readByHisWords(taskId: string, asks: readonly GoesOnAsk[], now: number): Promise<Array<{ thread: string; why: GoesOnRefusal }>> {
  if (!asks.length) return [];
  const store = await import('./threads-store.js');
  return store.writeThreadsFor(taskId, (cur) => {
    const r = goesOnIn(cur, asks, `task:${taskId}`, now);
    return { file: r.file, out: r.refused, ...(r.read.length ? { changed: { kind: 'swept' as const } } : {}) };
  });
}
