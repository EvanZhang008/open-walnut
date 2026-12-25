/**
 * The agent's word that his chat message goes on from its last answer (a card line's seen="yes";
 * 2026-12-24, the user: he had replied, and the answer he replied to was still his to acknowledge).
 *
 * What he types in the chat reads nothing by itself (threads-model.ts readsNothingNow, 2026-12-03: every
 * follow-up's answer must be read, not only the last), for Walnut cannot tell whether it is about the
 * card. The agent can, so its word makes one message a receipt for one answer, when all of these hold:
 *
 *   - the message is his own, typed in the chat, on this thread, in the turn that says so;
 *   - it came long enough after the answer for him to have read it (readAfter), so three questions typed
 *     before any answer came leave three answers to read;
 *   - the answer is the last one before it. An earlier one he never opened stays his to read;
 *   - no decision waited on him there when he wrote, and it holds no words only he may read (heldNamedOf).
 *     One this turn asks is about what comes next, so a line that asks may say it too.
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
import { statusItemsOf } from './thread-status5.js';
import { readOlder } from './thread-sweep-batch.js';
import { sweepUnseen } from './thread-sweep.js';
import { exchangesOf, nodeShared, readAfter, seenFrom, summaryReadText } from './thread-view.js';
import { heldNamedOf, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { sameWords, replyOfBox, wordsOf } from './thread-keep-one.js';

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

/** A decision waited on him on `t` at `at`: his choice settles that, never words the agent says go on from it. Pure. */
function decidedThen(t: OrgThread, at: string): boolean {
  if (t.reportAsk && t.reportAsk.at <= at) return true;
  if (t.state === 'needs') return !t.needsAt || t.needsAt <= at;
  return !t.reportAsk && statusItemsOf(t).some((x) => x.item.author === 'node' && x.item.decision);
}

/** `t` with its last answer before his message `his` read by it; the same `t` when that answer is read already. Pure. */
export function goesOnFrom(t: OrgThread, his: string | undefined, by: ThreadWriter, shared: ReadonlySet<string>, now: number, requests: boolean): OrgThread | { why: GoesOnRefusal } {
  const h = his === undefined ? undefined : t.messages.find((m) => m.id === his);
  const unread = sweepUnseen(t, now, shared);
  if (!h || !chatWordOf([h])) return unread.length ? { why: 'not_his' } : t;
  if (decidedThen(t, h.at)) return { why: 'decides' };
  const u = unread.filter((x) => x.at <= h.at).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!u) return t;
  const word = wordsOf(t, u), all = repliesOf(t);
  // He read the last thing said before it: the unread one is an earlier one, still his to read.
  const said = [...all.filter((r) => !isTold(r) && r.at <= h.at), ...exchangesOf(t).flatMap((x) => (x.answer && x.answer.at <= h.at ? [x.answer] : []))];
  if (said.some((r) => r.at > u.at && !sameWords(r.text, word))) return t;
  const answer = exchangesOf(t).find((x) => x.messages.some((m) => m.id === u.id))?.answer;
  const filedAt = seenFrom(answer ?? replyOfBox(all, u, word) ?? { at: u.at });
  if (!(u.id === 'description' ? readAfter({ at: u.at, text: summaryReadText(t), filedAt }, h.at) : readAfter({ at: u.at, text: word, filedAt }, h.at))) return { why: 'too_soon' };
  if (heldNamedOf(t, { ack_answers: [u] }, by).length) return { why: 'his_to_read' };
  const next = readOlder(t, [u], h.at, shared, { requests, by });
  return next === t ? t : byHisReply(t, next);
}

/** `goesOnFrom` for each thread asked, in the node's file. Pure. */
export function goesOnIn(file: ThreadsFile, asks: readonly GoesOnAsk[], by: ThreadWriter, now: number, requests: boolean): { file: ThreadsFile; read: string[]; refused: Array<{ thread: string; why: GoesOnRefusal }> } {
  const shared = nodeShared(file.threads);
  const next = new Map<string, OrgThread>();
  const refused: Array<{ thread: string; why: GoesOnRefusal }> = [];
  for (const a of asks) {
    const t = file.threads.find((x) => x.id === a.thread);
    if (!t || t.closed) continue;
    const r = goesOnFrom(t, a.his, by, shared, now, requests);
    if ('why' in r) refused.push({ thread: a.thread, why: r.why });
    else if (r !== t) next.set(t.id, r);
  }
  return { file: next.size ? { ...file, threads: file.threads.map((t) => next.get(t.id) ?? t) } : file, read: [...next.keys()], refused };
}

/** Write it on `taskId`'s threads; answers what was left off, and why. */
export async function readByHisWords(taskId: string, asks: readonly GoesOnAsk[], now: number): Promise<Array<{ thread: string; why: GoesOnRefusal }>> {
  if (!asks.length) return [];
  const [store, { threadsRequestsNow }] = await Promise.all([import('./threads-store.js'), import('./thread-requests-switch.js')]);
  return store.writeThreadsFor(taskId, (cur) => {
    const r = goesOnIn(cur, asks, `task:${taskId}`, now, threadsRequestsNow());
    return { file: r.file, out: r.refused, ...(r.read.length ? { changed: { kind: 'swept' as const } } : {}) };
  });
}
