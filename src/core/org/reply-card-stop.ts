/**
 * A reply's card lines, checked before its turn ends (experiment threads_reply_tag,
 * reply-card-switch.ts; 2026-11-25, the user: Walnut checks the format when the turn ends and sends
 * a wrong or missing line back in the same turn). The session's Stop hook hands Walnut the shape of
 * the reply's last lines with its card lines whole (providers/stop-unanswered-hook.ts
 * LAST_LINES_SCRIPT; never his words), and Walnut answers block, the way a request it has not
 * answered is named (sessions/unanswered-at-stop.ts), when:
 *  - a message of his that this turn read was filed under an open thread of the task, and the reply
 *    holds no card line for that thread;
 *  - a card line cannot be read, or names a thread that is not an open thread of the task;
 *  - a decision line (state needs) is refused by the store: it is written here, through the
 *    thread_update op's own write, so the refusal is the store's own text, and one that passes is
 *    not written a second time at the turn's end (reply-card.ts holdCards, reply-card-decision.ts
 *    upAlready). What the store would refuse because he wrote on the thread since it last waited, or
 *    it asked before, is named in the line's own attributes, all at once (`returned`): there is no
 *    second send-back to name the next one. A decision refused or not read here is also named by
 *    the next status question (status-thread-asked.ts), in case the session's corrected line fails
 *    too;
 *  - a merge the task's own Threads refuse, and a line's under="..." (threads_layers) the store would refuse;
 *  - a close on his own words (state done with words) the store refuses: written here like a
 *    decision line, so a session never needs a thread_update to close what he asked to close;
 *  - with threads_reply_is_card on, a line whose latest line is over its cap (lib/thread-latest.ts):
 *    sent back once (CARD_STOP_ONCE); given again too long, the turn's end writes it cut;
 *  - with threads_done_has_result on, an answered or done line whose summary a small model reads as
 *    holding nothing new for him (done-has-result.ts; one read for all such lines, begun before the
 *    other checks so it runs beside them). The line stays held as written: if the session gives none
 *    again, it is written so, and the same summary is never read twice, so its next word stands.
 * Once per turn (the hook says nothing on a stop it caused: `stop_hook_active`), and each thing is
 * named at most MAX_CARD_NUDGES times, so a session that cannot fix a line is not held again for it.
 * A session with no Stop hook, or spawned before the hook sent the last lines, is never held: its
 * threads without a line are asked by the status question, as before. Never throws.
 *
 * What goes back is answered with card lines alone (2026-11-25: a session sent back about its
 * threads wrote him a closing chat message about them, "I've left those three threads as they
 * are ..."). Every text is in CARD_STOP_LINES and names the line to write, never a thread_update
 * for what a line can say, and the reason ends by asking for the lines and no other words
 * (cardStopEnd): whatever else the session adds after a hook is a chat message to him. A line that
 * names no open thread, or no thread at all (a placeholder where the id belongs), has nothing to
 * write in its place, so it never holds a turn by itself (CARD_STOP_NO_HOLD); it is named beside
 * another thing that does. This is the only check of the Stop hook that asks a session
 * that writes card lines about its threads (thread-summary-stop.ts is off for it);
 * tests/core/org/stop-checks-guard.test.ts lists every check and every text.
 */
import { cardTagLine, CARD_TAG_FORM, readCardTags, type CardTag } from '../../lib/card-tag.js';
import { APART_ASKS, APART_EG, JOIN_ASKS, JOIN_EG, UNDER_ASKS, UNDER_EG } from './thread-asks.js';
import { asksThreads } from '../sessions/status-threads.js';
import { clause } from '../../utils/format.js';
import { log } from '../../logging/index.js';
import { endsDecision, holdCards, noteStopCheck, queuedThreads, readBefore, replyTurnOf, noteStopWrite, stopCheckLive } from './reply-card.js';
import { applyCloseCard, applyNeedsCard, CardLineLacks, cardsNow, closeKey, closesNow, needsKey, notOpenReason, upAlready, type CardLack } from './reply-card-decision.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { replyTagOn } from './reply-card-switch.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { LATEST_MAX, latestFits, oneLineOf, widthUnits } from '../../lib/thread-latest.js';
import { mergeThreads, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';
import { forNowAtStop, type ForNowHold } from './thread-for-now.js';
import { candidateWords, underNow, underRefusal } from './thread-under.js';
import { DONE_SAYS, type DoneKind } from './done-has-result.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { doneInTime, sentAtStop, startDoneRead, stopCheckEnded } from './done-read.js';
import { turnBound } from './reply-card-op.js';
import { lastTurnEnd, recordedEndBefore } from '../sessions/turn-ends.js';

export const MAX_CARD_NUDGES = 2;
/** A message of his older than this is not this turn's: its thread is the status question's to ask. */
const OWED_MS = 6 * 3600_000;
/** The hook waits five seconds for all its checks: this one gives up well before. */
const CHECK_MS = 3000;
const nudged = new Map<string, number>();
/** How many of the reply's last lines the Stop hook's shape holds (providers/stop-unanswered-hook.ts LAST_LINES_AWK). */
const SHAPE_LINES = 16;
/** A held line's part when the shape shows words above it (the words themselves are not in the shape). */
const WORDS_ABOVE = 'x';

/** For tests. */
export function resetCardNudges(): void { nudged.clear(); }

export interface CardStop {
  /** What to send back, or null when every line is in order. */
  reason: string | null;
  /** The threads the reason names. */
  threads: string[];
}

/**
 * His newest message on `t` that this session read and has not answered yet (the turn that is ending
 * answers it). `readBefore`: one filed up to then was read by a turn that has ended (reply-card.ts
 * readBefore, which a restart does not empty), so it is not this turn's, with or without its answer
 * kept under it. Pure.
 */
export function owedMessage(t: OrgThread, sid: string, nowMs: number, readBefore?: string): ThreadMessage | null {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.answer || m.via === 'letter' || m.sid !== sid || nowMs - Date.parse(m.at) > OWED_MS) continue;
    if (readBefore && m.at <= readBefore) continue;
    // A reply from a card above that has not reached this session yet.
    if (m.delivery && m.delivery.state !== 'delivered') continue;
    return m;
  }
  return null;
}

const endOf = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim();
const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The attributes a returned decision lacks, as the session writes them. */
const RETURN_ATTRIBUTES: Record<CardLack, string> = {
  since: 'since="what you did about his message"',
  decision: 'decision="same" (this decision again) or "new" (another: Walnut answers this thread and opens it as its own card)',
};

/**
 * Every text this check sends back, by what it names. `needs` passes the store's own refusal on
 * (threads-store.ts patchThread), which names thread_update only for what a line cannot carry
 * (supersedes, separate_reason, same_ask_reason), and says which attributes its fields are.
 */
export const CARD_STOP_LINES = {
  /** A line that could not be read (lib/card-tag.ts readCardTags names what is wrong). */
  unread: (error: string) => `a card line of your reply was not read: ${period(error)} Its form: ${CARD_TAG_FORM}`,
  /** A line that names no open thread of the task (reply-card.ts notOpenReason). */
  gone: (why: string) => `${clause(why)}. That line is not written; give no line for it.`,
  /** A state line with no thread id where one belongs (lib/card-tag.ts `unnamed`): a placeholder, "none", a made-up id. */
  unnamed: (value: string) => `a card line named no thread (thread=${JSON.stringify(value)}): a line is only for a thread whose id you were given, in the note on his message or here. That line is not written; give no line for it.`,
  merge: (thread: string, why: string) => `${thread} was not merged: ${period(why)}${/\buser_words\b/.test(why) ? ' In a merge line user_words is words="...".' : ''} Give it a line with its own state, or merge it into a thread that takes it${underNow() ? ' (a separate question of it: under="th-..." on its line)' : ''}.`,
  /** A close on his words (state done with words) the store refused (reply-card-decision.ts applyCloseCard). */
  close: (thread: string, why: string) => `${thread} was not closed. ${period(why)}${/\buser_words\b/.test(why) ? ' In a card line user_words is words="...".' : ''} Give it a line with its own state, or its line again with words="..." quoting him exactly.`,
  needs: (thread: string, why: string) => `the decision on ${thread} was not put to him. ${period(why)}${/\buser_kind\b/.test(why) ? ' In a card line user_kind is kind="..." and user_kind_why is why="...".' : ''}${/\boptions \[/.test(why) ? ' In a card line they are options="first; second", 1 to 5, the one you recommend first.' : ''} Its card line again, with that fixed.`,
  /** A decision the store would refuse because he wrote on the thread since it last waited, or it asked before (reply-card-decision.ts CardLineLacks): every attribute it lacks. */
  returned: (thread: string, lacks: readonly CardLack[]) => `the decision on ${thread} was not put to him: ${lacks.includes('since') ? 'he wrote on it since it last waited on him' : 'it asked him a decision before'}. Its line again with ${lacks.map((l) => RETURN_ATTRIBUTES[l]).join(' and ')}.`,
  /** A state line for a thread that waits on his decision: a line never ends one (reply-card.ts cardLines leaves it out). */
  waits: (thread: string) => `${thread} waits on his decision, and a state line does not end that: it was not written. If he has decided it or it needs him no more, settle it with thread_update {"id":"${thread}","state":"answered","reply":"<what he decided, or why it needs him no more, and what came of it>"}; if it still waits on him, give it no line.`,
  /** His message went to a thread the reply gave no line. */
  missing: (t: Pick<OrgThread, 'id' | 'title'>) => `your reply holds no card line for thread ${t.id} ${JSON.stringify(t.title)}, where his message went: ${cardTagLine(t.id)}, with its state (working, waiting, answered or done).`,
  /**
   * A thread Walnut opened for his message that the reply neither joined nor kept apart saying why
   * (thread-for-now.ts, threads_one_matter). With threads_layers on (`h.under`) it names three
   * outcomes: an ask that serves an open thread's work joins it (merge), a separate question of it hangs
   * under it (under), another matter stays apart; a thread waiting on his decision takes only the branch.
   */
  forNow: (h: ForNowHold) => {
    const head = `thread ${h.thread.id} ${JSON.stringify(h.thread.title)} is the thread Walnut opened for his message, and your reply did not place it yet.`;
    const merge = cardTagLine(h.thread.id).replace(/ state="[a-z]+"\/>$/, ' merge="th-..."/>');
    const apart = cardTagLine(h.thread.id).replace(/\/>$/, ' title="..." apart="<why>"/>');
    if (!h.under) return `${head} If he is still on the work of an open thread (${h.candidates.map((c) => `${c.id} ${JSON.stringify(c.title)}`).join('; ')}), join it: ${merge}. If it is another subject, its own line says which: ${apart}.`;
    // threads_layers: the three ways in the always-loaded rule's own words and examples (thread-asks.ts).
    return `${head} Open: ${h.candidates.map(candidateWords).join('; ')}. Serves its work (${JOIN_ASKS}): ${merge}. `
      + `A separate question of it (${UNDER_ASKS}): ${cardTagLine(h.thread.id).replace(/\/>$/, ' under="th-..."/>')}. `
      + `Another matter (${APART_ASKS}): ${apart}. E.g. pruning practice: ${JOIN_EG} joins it, ${UNDER_EG} goes under it, ${APART_EG} is its own.`;
  },
  /** A line's under="..." the store would refuse (thread-under.ts underRefusal: the switch, or the layer's own rules). */
  under: (thread: string, why: string) => `${thread} was not put under another thread: ${period(why)} Give it a line with its own state, or under="th-..." naming an open thread.`,
  /** A line's latest line (or, under words of the reply, its summary) over the card's cap (threads_reply_is_card): sent back once, then written cut. */
  latest: (thread: string, units: number) => `the latest line for ${thread} is ${units} width units, and his card shows ${LATEST_MAX} under the subject (a CJK character counts 2): its line again with a shorter latest="<what is newest>"; the rest belongs in the reply above it. Longer, it is cut with an ellipsis.`,
  /** An answered or done line whose summary would show him nothing new (done-has-result.ts): asked once, never judged on its next line. */
  nothing: (thread: string, kind: DoneKind) => `the line for ${thread} would put a Done card before him that ${DONE_SAYS[kind]}. If nothing is in for him yet, its line with state="waiting" (a team or something outside has it) or state="working"; ${underNow() ? 'if it serves the work of another open thread, its line with merge="th-..."; if a separate question of it, add under="th-..."' : 'if it is the same matter as another open thread, its line with merge="th-..."'}; if it asks him, its decision line (state="needs" with ask and options); if the result is in, the same line again with summary="<the result, with its proof's path or link>".`,
} as const;
export type CardStopKind = keyof typeof CARD_STOP_LINES;

/** The kinds with nothing to write in their place: named beside another thing, never holding a turn by themselves. */
export const CARD_STOP_NO_HOLD: readonly CardStopKind[] = ['gone', 'unnamed'];

/** The kinds named once only, never twice: a second line gets its way (a latest line too long is written cut). */
export const CARD_STOP_ONCE: readonly CardStopKind[] = ['latest'];

/** The kinds that ask for a call, not a line: what a line cannot carry (the end of a decision he was asked). */
export const CARD_STOP_CALLS: readonly CardStopKind[] = ['waits'];

/**
 * How every reason ends: the lines and nothing else, since anything else the session adds is a chat
 * message to him. `calls`: how many of the `count` things ask for a call instead of a line.
 */
export function cardStopEnd(count: number, calls = 0): string {
  if (calls >= count) return 'Do that now and write no words about it: anything you add is shown to him as chat.';
  if (calls) return 'Write only the lines asked for now, each on a line of its own, do what the rest name, and no other words about them: anything else you add is shown to him as chat.';
  return count === 1
    ? 'Write only this line now, and no other words about it: anything else you add is shown to him as chat.'
    : 'Write only these lines now, each on a line of its own, and no other words about them: anything else you add is shown to him as chat.';
}

/** The block reason for these things, one plain line each, ending with what to write. Pure. */
export function cardStopReason(lines: readonly string[], calls = 0): string {
  const end = cardStopEnd(lines.length, calls);
  return lines.length === 1 ? `Walnut: ${lines[0]} ${end}` : `Walnut, on the card lines of your reply:\n${lines.map((l) => `- ${l}`).join('\n')}\n${end}`;
}

/**
 * Decision lines that were not read (an attribute it does not know, two lines for one thread) are
 * marked as a refused decision is, so the next status question names their threads: never dropped
 * with only a log row (2026-11-25, a live session's corrected line was not read after its one
 * send-back, and nothing reached it). A thread another line of the turn wrote, or no open thread
 * of the task, is not marked. The turn's end tells such a line itself (reply-card-told.ts).
 */
export function noteUnreadDecisions(taskId: string, file: ThreadsFile, unread: ReadonlyArray<{ thread: string; needs: boolean }>, written: ReadonlySet<string> = new Set()): void {
  const ids = unread.filter((u) => u.needs && !written.has(u.thread) && !notOpenReason(file, u.thread)).map((u) => u.thread);
  if (!ids.length) return;
  noteLineAsks(taskId, ids, []);
  log.task.info('reply card lines: a decision line was not read, the status question names it', { taskId, threads: ids });
}

async function check(sid: string, tail: string, nowMs: number, turn: { gaveUp: boolean }): Promise<CardStop | null> {
  // When the turn before this one ended, read before any await: a check that outlives the hook's
  // wait runs on after this turn's end is noted (session-hooks/builtins.ts noteTurnEnd), and read
  // then the bound would be this turn's own end, older than none of its ops (review 2026-12-02).
  const prevMem = lastTurnEnd(sid);
  const { isFollower } = await import('../server-role.js');
  if (isFollower() || !(await replyTagOn())) return null;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sid).catch(() => null);
  const taskId = rec?.taskId;
  if (!taskId) return null;
  // After a restart: the record's turn ends from before this check began (only a turn's end writes them).
  const prevEnd = endOf(prevMem ?? recordedEndBefore(rec, nowMs));
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([taskId]).catch(() => []))[0];
  if (!task || task.phase === 'COMPLETE' || !asksThreads(task)) return null;
  // threads_reply_is_card: lines are read wherever they stand; the shape holds no words, so no part is kept (the turn's end reads them).
  const replyIsCard = replyIsCardNow();
  const shaped = readCardTags(tail, { under: underNow(), reply: replyIsCard });
  const read = replyIsCard ? { ...shaped, cards: shaped.cards.map(({ part, ...c }) => ({ ...c, ...(part ? { part: WORDS_ABOVE } : {}) })) } : shaped;
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(taskId);
  // The shape is lossy by nature (an older hook keeps only a tag's first line, the 16-line window,
  // a line over its byte limit): a start with no end in it may be a whole tag in the reply. Never
  // sent back nor noted from here; the turn's end reads the whole reply and tells one that is truly
  // unclosed (reply-card.ts applyReplyCards). 2026-12-01: an older hook's shape of a right tag over
  // lines was sent back as unclosed.
  const cut = new Set(read.unclosed ?? []);
  noteUnreadDecisions(taskId, file, read.unread.filter((u) => !u.unclosed));
  const things: Array<{ key: string; kind: CardStopKind; line: string; thread?: string }> = read.errors.filter((e) => !cut.has(e)).map((e) => ({ key: `unread:${e}`, kind: 'unread', line: CARD_STOP_LINES.unread(e) }));
  for (const value of new Set(read.unnamed)) things.push({ key: `unnamed:${value}`, kind: 'unnamed', line: CARD_STOP_LINES.unnamed(value) });
  const good: CardTag[] = [];
  const asked: string[] = [];
  // The decision lines the store refused, with why: the turn's end names them when this check's answer was given up on.
  const refusedNeeds = new Map<string, LineRefusal>();
  const named = new Set<string>();
  const now = cardsNow(file, read.cards);
  // Begun first, so its model read runs beside the writes below; it may outlast this check (done-read.ts).
  // With threads_reply_is_card on the card is the reply, which the shape does not hold: the turn's end reads it.
  const doneRead = startDoneRead(taskId, sid, file.threads, replyIsCard ? [] : now, turn);
  for (const c of now) {
    named.add(c.thread);
    const gone = notOpenReason(file, c.thread);
    if (gone) { things.push({ key: `gone:${c.thread}`, kind: 'gone', thread: c.thread, line: CARD_STOP_LINES.gone(gone) }); continue; }
    // He asked to close it, in his own words on the line: closed here, by the store's own rules.
    if (closesNow(c)) {
      // The turn's end stopped waiting for this check: it writes nothing more (reply-card.ts stopCheckLive).
      if (!stopCheckLive(sid, turn)) continue;
      noteStopWrite(sid, turn, closeKey(c), true);
      try {
        await applyCloseCard(taskId, sid, c);
        asked.push(closeKey(c));
      } catch (err) {
        things.push({ key: `close:${closeKey(c)}`, kind: 'close', thread: c.thread, line: CARD_STOP_LINES.close(c.thread, errorText(err)) });
        continue;
      } finally { noteStopWrite(sid, turn, closeKey(c), false); }
      good.push(c);
      continue;
    }
    // A line that says a decision still before him is over: never written, and never dropped unsaid.
    if (!c.merge && endsDecision(c.state) && file.threads.find((t) => t.id === c.thread)?.state === 'needs') {
      things.push({ key: `waits:${c.thread}`, kind: 'waits', thread: c.thread, line: CARD_STOP_LINES.waits(c.thread) });
      continue;
    }
    // A merge inside the task's own Threads is tried on a copy; one across its tree is judged where it is written.
    if (c.merge && file.threads.some((t) => t.id === c.merge)) {
      // This reply answers his question on the thread it merges (thread-question.ts questionAnswered).
      try { mergeThreads(file, c.thread, c.merge, `task:${taskId}`, new Date(nowMs).toISOString(), { replyTurn: replyTurnOf(sid, task, nowMs), ...(c.words ? { userWords: c.words } : {}) }); } catch (err) {
        // threads_join_later: a join refused only because its target waits on his decision is kept now, whatever the reply becomes, and told as kept.
        const kept = await (await import('./threads-store.js')).rememberRefusedJoin(taskId, err).catch(() => null);
        things.push({ key: `merge:${c.thread}:${c.merge}`, kind: 'merge', thread: c.thread, line: CARD_STOP_LINES.merge(c.thread, kept ?? errorText(err)) });
        continue;
      }
    }
    // threads_layers: a line's under="..." is tried as the store would write it (its own layer refusals, thread-under.ts).
    const underWhy = c.under && !c.merge ? underRefusal(file, c.thread, c.under, `task:${taskId}`, new Date(nowMs).toISOString()) : null;
    if (underWhy) { things.push({ key: `under:${c.thread}:${c.under}`, kind: 'under', thread: c.thread, line: CARD_STOP_LINES.under(c.thread, underWhy) }); continue; }
    // threads_reply_is_card: a latest line over the cap goes back once (the line stays held as written).
    const latest = replyIsCard ? c.latest ?? (c.part ? c.summary : undefined) : undefined;
    if (latest && !latestFits(latest)) things.push({ key: `latest:${c.thread}`, kind: 'latest', thread: c.thread, line: CARD_STOP_LINES.latest(c.thread, widthUnits(oneLineOf(latest))) });
    // threads_reply_is_card: a decision whose description is the reply's words above it is written at the turn's end, which reads them.
    if (replyIsCard && c.state === 'needs' && !c.summary?.trim() && c.part) { good.push(c); continue; }
    // A decision already up with these words and choices stands as it is (an earlier turn's line, repeated).
    if (c.state === 'needs' && !upAlready(file.threads, c)) {
      // The turn's end stopped waiting for this check: it writes nothing more, the turn's end writes it.
      if (!stopCheckLive(sid, turn)) continue;
      // While it is written (its whole-card read can outlast this check's time) the turn's end waits for it (reply-card.ts).
      noteStopWrite(sid, turn, needsKey(c), true);
      try {
        // The session's own op of this turn stands: nothing is written, and the turn's end tells the line (reply-card-op.ts).
        if (!(await applyNeedsCard(taskId, sid, c, turnBound(sid, prevEnd))).yielded) asked.push(needsKey(c));
      } catch (err) {
        // Named by the next status question too, until a line for it is written.
        noteLineAsks(taskId, [c.thread], []);
        refusedNeeds.set(needsKey(c), refusal.needs(c, err));
        things.push(err instanceof CardLineLacks
          ? { key: `needs:${needsKey(c)}`, kind: 'returned', thread: c.thread, line: CARD_STOP_LINES.returned(c.thread, err.lacks) }
          : { key: `needs:${needsKey(c)}`, kind: 'needs', thread: c.thread, line: CARD_STOP_LINES.needs(c.thread, errorText(err)) });
        continue;
      } finally { noteStopWrite(sid, turn, needsKey(c), false); }
    }
    good.push(c);
  }
  // A held line never carries the shape's stand-in for its part: the turn's end has the words, or none.
  holdCards(sid, good.map(({ part: _p, ...c }) => c), asked, nowMs, turn, refusedNeeds);
  // Held once each: one this check already named goes to the turn end's judge (thread-for-now.ts).
  for (const h of forNowAtStop(file, now, sid, readBefore(sid, task.status_report))) if (!nudged.has(`${taskId}:fornow:${h.thread.id}`)) things.push({ key: `fornow:${h.thread.id}`, kind: 'forNow', thread: h.thread.id, line: CARD_STOP_LINES.forNow(h) });
  const queued = await queuedThreads(sid);
  // threads_reply_is_card: a line may stand anywhere, and the shape holds only the reply's last lines,
  // so a line owed is asked only when the shape is the whole reply (the status question asks the rest).
  const owedKnown = !replyIsCard || tail.split('\n').length < SHAPE_LINES;
  for (const t of file.threads) {
    if (!owedKnown) break;
    // A line for it that was not read is named above already.
    if (t.closed || t.movedTo || named.has(t.id) || queued.has(t.id) || things.some((x) => x.thread === t.id) || read.unread.some((u) => u.thread === t.id) || read.errors.some((e) => e.includes(t.id))) continue;
    const m = owedMessage(t, sid, nowMs, readBefore(sid, task.status_report));
    if (!m) continue;
    things.push({ key: `missing:${t.id}:${m.id}`, kind: 'missing', thread: t.id, line: CARD_STOP_LINES.missing(t) });
  }
  // A verdict within its share of this check goes back now; a later one is told at the turn's end.
  const done = await doneRead;
  const inTime = await doneInTime(done);
  for (const [thread, v] of inTime) {
    if (things.some((x) => x.thread === thread)) continue;
    things.push({ key: `nothing:${thread}:${now.find((c) => c.thread === thread)?.summary ?? ''}`, kind: 'nothing', thread, line: CARD_STOP_LINES.nothing(thread, v.kind) });
  }
  // Nobody waits for this answer any more, so nothing goes back: nothing counts as named, and the turn's end tells the verdict.
  if (turn.gaveUp) { sentAtStop(done, []); return null; }
  const open = things.filter((x) => (nudged.get(`${taskId}:${x.key}`) ?? 0) < (CARD_STOP_ONCE.includes(x.kind) ? 1 : MAX_CARD_NUDGES)).slice(0, 8);
  // A line for no open thread, or for no thread at all, has nothing to write in its place: it holds no turn by itself.
  const due = open.some((x) => !CARD_STOP_NO_HOLD.includes(x.kind)) ? open : [];
  for (const x of due) nudged.set(`${taskId}:${x.key}`, (nudged.get(`${taskId}:${x.key}`) ?? 0) + 1);
  // Only a verdict that goes back now counts as sent; the turn's end tells the rest (past its sends, or nothing held the turn).
  sentAtStop(done, due.flatMap((x) => (x.kind === 'nothing' && x.thread ? [x.thread] : [])));
  // What else goes back now marks nothing said: its hook may time out at the CLI, so the turn's end tells it too
  // (reply-card-told.ts); a Done check verdict sent back now is not told again (done-read.ts), as its line asks once.
  // A long-running server: forget the oldest names.
  while (nudged.size > 2000) nudged.delete(nudged.keys().next().value as string);
  return { reason: due.length ? cardStopReason(due.map((x) => x.line), due.filter((x) => CARD_STOP_CALLS.includes(x.kind)).length) : null, threads: [...new Set(due.flatMap((x) => (x.thread ? [x.thread] : [])))] };
}

/**
 * `tail`: the reply's last lines as the Stop hook sent them (absent: a hook that sends none, so
 * nothing is checked). Null when this session writes no card lines, or the check could not finish in time.
 */
export async function cardLinesAtStop(callerSid: string | undefined, tail: unknown, nowMs = Date.now()): Promise<CardStop | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid || typeof tail !== 'string') return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // It goes on after its time ran out (a decision line may be half written): the turn's end waits for it a moment.
  const turn = { gaveUp: false };
  const run = check(sid, tail, nowMs, turn);
  noteStopCheck(sid, turn, run);
  // However it ends, a Done check read it began is decided (done-read.ts): the turn's end waits for that.
  void run.then(() => stopCheckEnded(turn), () => stopCheckEnded(turn));
  try {
    return await Promise.race([
      run,
      new Promise<null>((r) => { timer = setTimeout(() => { turn.gaveUp = true; r(null); }, CHECK_MS); timer.unref?.(); }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
