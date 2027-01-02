/**
 * A decision in a reply the Stop hook held is stored while the turn goes on (2026-12-23: a card said a decision
 * was his for nine minutes with nothing to press, since its line was written at the turn's end only). The check before
 * the turn's end writes nothing (reply-card-stop.ts `waits`): once the turn is sent on, the words he already reads in
 * the chat are the reply, so its decision lines are written here from them, through the turn end's own write. The turn's
 * end then knows they are up (reply-card-held.ts noteAskedEarly). A reply taken back to be written again is never read
 * here (web/routes/api-v1.ts); a line refused is left for the turn's end, which writes it and tells it, and so is one with no
 * ask=: the turn goes on, and its own thread_update or last reply may give the question, which nothing would say is this one.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { namesNoQuestion } from '../../lib/card-question.js';
import { readTurnBlocks } from '../../lib/card-turn-blocks.js';
import { linesNamingChat } from './reply-card-named-chat.js';
import { log } from '../../logging/index.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { queueCardWrite } from '../sessions/status-thread-carded.js';
import { cardReadNow } from './card-read-now.js';
import { applyNeedsCard, cardsNow, needsKey, sameAskAs, upAlready } from './reply-card-decision.js';
import { saysSame } from './reply-card-asks.js';
import { stillAsks } from './ask-alike.js';
import { sameDecisionId } from './ask-id-words.js';
import { holdsCards, noteAskedEarly } from './reply-card-held.js';
import { turnBound } from './reply-card-op.js';
import { decisionNamedIn } from './thread-answer-facts.js';
import { pressOf } from './thread-pressed.js';
import type { CardStop } from './reply-card-stop.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { replyPartText } from './reply-part.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { writtenByTurn } from './turn-wrote.js';

/**
 * What he wrote or pressed since `at` on a decision that is off the card now, which `unread` says the reply never saw. Any words
 * he typed took it off, a question back too (thread-return.ts): they wait for their answer, "No reply yet", and nothing is asked over them.
 * What names another question of the card settled that one, where the card's own waits still. Pure.
 */
function settledSince(t: OrgThread, at: string | undefined, unread: (m: ThreadMessage) => boolean = () => true): ThreadMessage[] {
  const waits = !!t.askId && stillAsks(t, t.askId), ofAnother = (m: ThreadMessage): boolean => { const id = decisionNamedIn(m); return waits && !!id && !sameDecisionId(id, t.askId); };
  return !at || t.state === 'needs' ? [] : t.messages.filter((m) => m.at > at && unread(m) && !ofAnother(m));
}

/**
 * The decision lines a turn's end writes, of `needs`, over `threads` as they are. One his thread asked before this end
 * (this turn stored it early, `mine.early`, or its question is the thread's own) that he settled in words the reply never
 * saw is not asked again: its thread goes to `answered`. A line that asks in other words, which may be another decision, is
 * told to the session, and so is the same one he pressed before the turn came to it, or where he typed: only his press is known to decide it, and words that did not
 * (a question back) would leave him with no question and the session sure that it asks. One stored early that still waits, asked in other words, is that same one: the session
 * was never told it is up. A new decision has a thread of its own. Pure but for `answered` and `refuse`.
 */
export function turnDecisions(mine: { asked: ReadonlySet<string>; early?: ReadonlyMap<string, string> }, needs: readonly CardTag[], threads: readonly OrgThread[], saw: (t: OrgThread, m: ThreadMessage) => boolean, answered: string[], refuse: (r: LineRefusal) => void): CardTag[] {
  return needs.flatMap((c) => {
    const t = c.decision === 'new' ? undefined : threads.find((x) => x.id === c.thread);
    if (!t) return [c];
    const early = mine.early?.get(t.id), same = sameAskAs(t, c) || saysSame(t, c);
    if (early && t.state === 'needs' && !c.decision && !mine.asked.has(needsKey(c))) return [{ ...c, decision: 'same' as const }];
    const his = settledSince(t, early ?? (same ? t.needsAt : undefined), (m) => !saw(t, m));
    if (!his.length) return [c];
    answered.push(t.id);
    if (same && !his.every((m) => pressOf(t, m))) refuse(refusal.needs(c, new Error(`he wrote on ${t.id} while this turn ran, so this question was not put to him again: read his words first, and ask it again if they leave it open`)));
    // His press on one this turn put up is that one's answer, and no news. Pressed before the line was written, the line asked for nothing, and the session is told as for any other.
    else if (!same || !early) refuse(refusal.needs(c, new Error(`he answered the decision on ${t.id} while this turn ran, so this one was not put to him: read his answer first, and ask again only when it is another decision`)));
    return [];
  });
}

/** Write the decisions `waits` of session `sid`'s held reply, whose words are `reply`. In the queue of the session's card writes, so the turn's end comes after. Never throws. */
export function askHeldDecisions(input: { sid: string; reply: string | undefined; waits: NonNullable<CardStop['waits']>; nowMs?: number }): Promise<void> {
  const { sid, reply, waits: { taskId, cards, prevEndedAt } } = input;
  if (!reply?.trim() || !cards.length) return Promise.resolve();
  const at = new Date(input.nowMs ?? Date.now()).toISOString();
  const bound = turnBound(sid, prevEndedAt);
  return queueCardWrite(sid, async () => {
    const store = await import('./threads-store.js');
    for (const wait of cards) {
      let note: ReturnType<typeof noteAskedEarly> | undefined;
      try {
        // The turn's end took the check's lines meanwhile: it writes them all.
        if (!holdsCards(sid)) return;
        const was = await store.readThreads(taskId);
        const reads = readTurnBlocks([reply], cardReadNow()).reads.map((r) => ({ cards: cardsNow(was, r.cards) })), file = await (await import('./thread-chat-back.js')).chatLinesBack(taskId, sid, was, reads), line = reads.flatMap((r) => r.cards).find((x) => needsKey(x) === needsKey(wait));
        // As the turn's end reads it: a chat-only message it names joins after it, so its number is not told as wrong (reply-card-named-chat.ts).
        const c = line && linesNamingChat(file, sid, reads)(file)(line);
        // request="#57" while he wrote in this turn: whether his message joins #57 is known with all the turn's lines (request-place.ts requestLines).
        if (c?.viaRequest && was.threads.some((t) => (t.id === c.thread || (t.forNow && t.chatOnly)) && t.messages.some((m) => !prevEndedAt || m.at > prevEndedAt))) continue;
        // One that answers the question before it first (words=): the turn's end writes both, in that order.
        if (!c || c.words || namesNoQuestion(c) || !(c.summary?.trim() || replyPartText(c.part))) continue;
        // He settled this very question before it was stored: the turn's end, which knows what the reply saw, decides.
        const t = file.threads.find((x) => x.id === c.thread);
        if (t && sameAskAs(t, c) && settledSince(t, t.needsAt)) continue;
        note = noteAskedEarly(sid, c.thread, needsKey(c), at);
        // Up already from an earlier turn: he may answer it now, and the turn's end must know as much.
        if (upAlready(file.threads, c, bound)) continue;
        const saidOut = note.said;
        const put = await writtenByTurn({ sid, at }, () => applyNeedsCard(taskId, sid, c, bound, saidOut));
        if (put.yielded) { note.undo(); continue; }
        log.task.info('reply card lines: a held reply\'s decision is stored before its turn ends', { taskId, sessionId: sid, thread: c.thread });
      } catch (err) {
        note?.undo();
        // The turn's end went on without it (a write that outlasted its place in the queue): the next status question names it.
        if (!holdsCards(sid)) noteLineAsks(taskId, [wait.thread], []);
        log.task.info('reply card lines: a held reply\'s decision waits for the turn\'s end', { taskId, sessionId: sid, thread: wait.thread, why: err instanceof Error ? err.message : String(err) });
      }
    }
  });
}
