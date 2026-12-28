/**
 * The agent's word that his chat message goes on from its last answer (a card line's seen="yes";
 * 2026-12-24, the user: he had replied, and the answer he replied to was still his to acknowledge).
 *
 * What he types in the chat reads nothing by itself (threads-model.ts readsNothingNow, 2026-12-03: every
 * follow-up's answer must be read, not only the last), for Walnut cannot tell whether it is about the
 * card. The agent can, so its word makes one message a receipt for one answer, when all of these hold:
 *
 *   - the message is his own, typed in the chat, on this thread, in the turn that says so;
 *   - it came GOES_ON_AFTER_MS or more after the answer, one fixed time whatever the answer's length, so three
 *     questions typed before any answer came leave three answers to read;
 *   - the answer is the last one before it. An earlier one he never opened stays his to read;
 *   - it holds no words only he may read (heldNamedOf).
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
import { pressOlder } from './thread-sweep-batch.js';
import { sweepUnseen } from './thread-sweep.js';
import { exchangesOf, nodeShared, seenFrom } from './thread-view.js';
import { heldNamedOf, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { sameWords, replyOfBox, wordsOf } from './thread-keep-one.js';

/**
 * An answer that came less than this before his message may have landed while he was typing: it stays his to read. One time for
 * every length. 10 seconds is shorter than he often types; a minute would leave unread what he plainly answered in a live chat.
 */
export const GOES_ON_AFTER_MS = 30_000;

/** Why the mark was left off. */
export type GoesOnRefusal = 'not_his' | 'too_soon' | 'decides' | 'his_to_read';

/** A thread, and the message of his (of this turn) the agent says goes on from its last answer; none: he wrote nothing there this turn. */
export interface GoesOnAsk { thread: string; his?: string }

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
    return !his && turn.length ? [] : [{ thread: t.id, ...(his ? { his: his.id } : {}) }];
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

/** What the node said on `t` by `at` other than the decisions `d`, each with its time: its replies ("on it" is none), and the answers under his messages. A question these very words answered goes with the decisions. Pure. */
function saidBy(t: OrgThread, all: readonly ThreadReply[], d: WaitingDecisions, at: string): Array<{ at: string; text: string }> {
  return [
    ...all.filter((r) => !isTold(r) && r.at <= at && !d.is(r) && !(r.kind === 'ask' && r.acted?.at === at)),
    ...exchangesOf(t).flatMap((x) => (x.answer && x.answer.at <= at && !d.says(x.messages[0]!.id, x.answer.at, x.answer.text) ? [x.answer] : [])),
  ];
}

/** `t` with its last answer before his message `his` read by it; the same `t` when that answer is read already. Pure. */
export function goesOnFrom(t: OrgThread, his: string | undefined, by: ThreadWriter, shared: ReadonlySet<string>, now: number): OrgThread | { why: GoesOnRefusal } {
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
  const u = unread.filter((x) => x.at <= h.at).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!u) return none();
  const word = wordsOf(t, u);
  // He read the last thing said before it: the unread one is an earlier one, still his to read.
  if (said.some((r) => r.at > u.at && !sameWords(r.text, word))) return none();
  const answer = exchangesOf(t).find((x) => x.messages.some((m) => m.id === u.id))?.answer;
  const filedAt = seenFrom(answer ?? replyOfBox(all, u, word) ?? { at: u.at });
  if (!(Date.parse(h.at) - Date.parse(filedAt) >= GOES_ON_AFTER_MS)) return { why: 'too_soon' };
  if (heldNamedOf(t, { ack_answers: [u] }, by).length) return { why: 'his_to_read' };
  const next = pressOlder(t, [u], h.at, shared, by);
  return next === t ? t : byHisReply(t, next);
}

/** `goesOnFrom` for each thread asked, in the node's file. Pure. */
export function goesOnIn(file: ThreadsFile, asks: readonly GoesOnAsk[], by: ThreadWriter, now: number): { file: ThreadsFile; read: string[]; refused: Array<{ thread: string; why: GoesOnRefusal }> } {
  const shared = nodeShared(file.threads);
  const next = new Map<string, OrgThread>();
  const refused: Array<{ thread: string; why: GoesOnRefusal }> = [];
  for (const a of asks) {
    const t = file.threads.find((x) => x.id === a.thread);
    if (!t || t.closed) continue;
    const r = goesOnFrom(t, a.his, by, shared, now);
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
