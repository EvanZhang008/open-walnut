/**
 * A reply's card lines, checked before its turn ends (experiment threads_reply_tag,
 * reply-card-switch.ts; 2026-11-25, the user: Walnut checks the format when the turn ends and sends
 * a wrong or missing line back in the same turn). The session's Stop hook hands Walnut the shape of
 * the reply's last lines with its card lines whole (providers/stop-unanswered-hook.ts
 * LAST_LINES_SCRIPT; never his words), and Walnut answers block, the way a request it has not
 * answered is named (sessions/unanswered-at-stop.ts), when:
 *  - a message of his that this turn read was filed under an open thread of the task, and the reply
 *    holds no card line for that thread (with threads_reply_is_card: no message of the turn since his
 *    message reached it does, turnLinesSoFar, reachedTurn), nor did this session write that thread
 *    since (wroteSince);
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
 *  - with threads_reply_said in force (and threads_requests), a line's continues or replaces the turn
 *    end's write would refuse (thread-requests-said.ts validateSaid, the same check on the threads as
 *    they stand: saidRefusedNow): held ONCE for that attribute as written (a new wrong value on a later
 *    turn is held again), with the thread's numbers or where the request is now. Nothing of the line is
 *    written here: it is held as written for the turn's end (holdCards), so an end that cannot see this
 *    message (wordless, or only the last message) still writes it, a close on his words too. The
 *    turn's next stop is never checked (the hook's `stop_hook_active`), so the turn end's brake takes a
 *    line still wrong: its state written, its reply filed by today's rule, told once (reply-card-told.ts refusal.said). A
 *    decision line is not held for it: its ask stays under his newest request whatever it names, and
 *    it is written here as before, its refused place handed to the turn's end (holdCards `said`);
 *  - a decision line whose words are alike the task's own open ask with no certain id joining them
 *    (ask-alike.ts alikeOpenAsk; the owner, 2026-12-15: the server brakes it, not a prompt): once
 *    (ALIKE_NUDGES), asking it to say whether it is that decision (its line again naming its id, decision="ask-...")
 *    or write nothing. The line is written all the same: until the session says so, both show;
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
import { owesNoLine } from './thread-agent-files.js';
import { CARD_TAG_NAME, cardTagLine, CARD_TAG_FORM, readCardTags, type CardTag } from '../../lib/card-tag.js';
import { readCardTurn } from '../../lib/card-turn.js';
import { NO_TURN_WINDOW, turnWindowOf, type TurnWindow } from '../session-hooks/turn-window.js';
import { cameAfter, reachedTurn, wroteSince } from './reply-turn-reached.js';
import { asksThreads } from '../sessions/status-threads.js';
import { clause } from '../../utils/format.js';
import { log } from '../../logging/index.js';
import { endsDecision, holdCards, noteStopCheck, readBefore, replyTurnOf, noteStopWrite, stopCheckLive } from './reply-card.js';
import { fenceTurn, queuedLines, queuedUnread } from './reply-queued.js';
import { writtenByTurn } from './turn-wrote.js';
import { applyCloseCard, applyNeedsCard, CardLineLacks, cardsNow, turnLinesNow, closeKey, closesNow, needsKey, notOpenReason, upAlready, type CardLack } from './reply-card-decision.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { replyTagOn } from './reply-card-switch.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { cardReadNow } from './card-read-now.js';
import { mergeThreads, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';
import { forNowAtStop } from './thread-for-now.js';
import { underHisClose, underNow, underRefusal } from './thread-under.js';
import { joinWords, mergeLineRefused, mergeLineRefusal } from './thread-agent-files-switch.js';
import { forNowStopLine } from './card-stop-for-now.js';
import { tldrRefusalOn } from './thread-tldr-check.js';
import { DONE_SAYS, type DoneKind } from './done-has-result.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { saidRefusedNow, type SaidRefusal } from './thread-requests-said.js';
import { saidLinesNow } from './reply-said.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import { doneInTime, sentAtStop, startDoneRead, stopCheckEnded, stopCheckHeard } from './done-read.js';
import { turnBound } from './reply-card-op.js';
import { alikeOpenAsk, alikeStopKey, noteAlikeSentBack, type AlikeAsk } from './ask-alike.js';
import { cutEnd } from '../text-cut.js';
import { lastTurnEnd, recordedEndBefore } from '../sessions/turn-ends.js';

export const MAX_CARD_NUDGES = 2;
/** A place a line names (threads_reply_said) holds once per value written; a turn's own next stop is never checked (stop_hook_active), so a turn is held once: after that the turn end's brake tells it. */
export const SAID_NUDGES = 1;
/** A line alike the task's open ask is asked once which it is: its answer, or none, stands (ask-alike.ts). */
export const ALIKE_NUDGES = 1;
/** How much of the task's ask the `alike` line quotes. */
const ALIKE_ASK_MAX = 160;
/** A message of his older than this is not this turn's: its thread is the status question's to ask. */
const OWED_MS = 6 * 3600_000;
/** The hook waits five seconds for all its checks: this one gives up well before. */
const CHECK_MS = 3000;
/** Send-backs per task and thing, in memory: a restart may send one again, once per process (ask-alike.ts header). */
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
 * kept under it. `unread`: his lines still in the session's queue (reply-queued.ts), which this
 * turn never read: a later turn's to answer. Pure.
 */
export function owedMessage(t: OrgThread, sid: string, nowMs: number, readBefore?: string, unread?: (m: ThreadMessage) => boolean): ThreadMessage | null {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.answer || m.via === 'letter' || m.sid !== sid || nowMs - Date.parse(m.at) > OWED_MS || unread?.(m)) continue;
    if (readBefore && m.at <= readBefore) continue;
    // A reply from a card above that has not reached this session yet.
    if (m.delivery && m.delivery.state !== 'delivered') continue;
    return m;
  }
  return null;
}

/**
 * Where the turn owed a line starts (decision B): the turn's own start (reply-turn-read.ts replyTurnOf:
 * the memory, else with threads_reply_is_card the session record's read mark, so a restart does not
 * owe a line for an earlier turn's message), else what readBefore knows (the stored report's turn end).
 */
export function owedFrom(sid: string, task: Parameters<typeof replyTurnOf>[1], nowMs: number, rec?: Parameters<typeof replyTurnOf>[3]): string | undefined {
  return replyTurnOf(sid, task, nowMs, rec).after ?? readBefore(sid, task.status_report);
}

const windowLost = (sid: string, err: unknown) => log.task.warn('reply card lines: the turn\'s earlier messages could not be read, the reply\'s last lines alone are', { sessionId: sid, error: errorText(err) });

/** The dispatcher's window of the turn, read at once (review step 2b r1, minor 3): a check that outlives the hook's wait never reads the next turn's. Never throws. */
function windowNow(sid: string): TurnWindow {
  try { return turnWindowOf(sid); } catch (err) { windowLost(sid, err); return NO_TURN_WINDOW; }
}

/**
 * The lines of the turn's messages so far (decision B, 2026-12-11: a line in an earlier message was
 * judged missing, as the Stop hook's shape holds only the reply's last lines), each message's named as
 * the threads are now, with the message's place in the turn's order (reachedTurn). The messages are the
 * dispatcher's window of the turn (session-hooks/derive/session.ts peekTurnWindow: read, never taken,
 * the same messages the turn's end reads), so the reply itself may be among them: they only ever place
 * or name a thread here, never write or refuse one (the shape alone does that, as before). Only a
 * message holding a tag is read. Any error: none, logged, and the shape alone is read as before. Never throws.
 */
function turnLinesSoFar(sid: string, win: TurnWindow, file: ThreadsFile, replyIsCard: boolean): Array<{ card: CardTag; seq: number }> {
  try {
    const tagged = win.messages.filter((x) => x.text.includes(`<${CARD_TAG_NAME}`));
    const texts = tagged.map((x) => x.text);
    if (!texts.length) return [];
    return turnLinesNow(file, readCardTurn(texts, cardReadNow(replyIsCard))).flatMap((r, i) => r.cards.map((card) => ({ card, seq: tagged[i].seq })));
  } catch (err) {
    windowLost(sid, err);
    return [];
  }
}

const endOf = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim();
const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const quoteAsk = (ask: string) => { const w = ask.replace(/\s+/g, ' ').trim(); return w.slice(0, cutEnd(w, ALIKE_ASK_MAX)); };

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
  /** A thread Walnut opened for his message that the reply neither joined nor kept apart saying why (card-stop-for-now.ts). */
  forNow: forNowStopLine,
  /** threads_explicit_open: a line's latest= that is no TL;DR of its thread (thread-tldr-check.ts): give the line again with one. */
  tldr: (why: string) => `${why} Give the line again with latest="<what it is; where it stands>".`,
  /** A line's under="..." the store would refuse (thread-under.ts underRefusal: the switch, or the layer's own rules). */
  under: (thread: string, why: string) => `${thread} was not put under another thread: ${period(why)} Give it a line with its own state, or under="th-..." naming an open thread.`,
  /** An answered or done line whose summary would show him nothing new (done-has-result.ts): asked once, never judged on its next line. */
  /** A line's continues or replaces the turn end's write would refuse (thread-requests-said.ts validateSaid): `why` names the thread's numbers, or where the request is now. */
  said: (r: Pick<SaidRefusal, 'thread' | 'what' | 'attr' | 'why'>) => `the line for ${r.thread} names a place for its reply that Walnut cannot take: ${r.attr} (${r.why}). Its line again with ${r.what}="..." naming one that holds, or without ${r.what} for Walnut to place the reply itself.`,
  /** A decision line alike the task's own open ask, no certain id joining them (ask-alike.ts): it says which, or nothing. */
  alike: (thread: string, a: AlikeAsk) => `the decision on ${thread} looks like the open "${quoteAsk(a.ask)}" ${a.on ? `on ${a.on}` : 'the task asks'}: if it is that one, its line again with decision="${a.id}"; else write nothing.`,
  nothing: (thread: string, kind: DoneKind) => `the line for ${thread} would put a Done card before him that ${DONE_SAYS[kind]}. If nothing is in for him yet, its line with state="waiting" (a team or something outside has it) or state="working"; ${underNow() ? `if it serves the work of another open thread, ${joinWords(cardTagLine(thread), thread)}; if a separate question of it, add under="th-..."` : `if it is the same matter as another open thread, ${joinWords(cardTagLine(thread), thread)}`}; if it asks him, its decision line (state="needs" with ask and options); if the result is in, ${replyIsCardNow() ? 'say it in the reply above the same line, with its proof\'s path or link' : 'the same line again with summary="<the result, with its proof\'s path or link>"'}.`,
} as const;
export type CardStopKind = keyof typeof CARD_STOP_LINES;

/** The kinds with nothing to write in their place: named beside another thing, never holding a turn by themselves. */
export const CARD_STOP_NO_HOLD: readonly CardStopKind[] = ['gone', 'unnamed'];

/** The kinds that ask for a call, not a line: what a line cannot carry (the end of a decision he was asked). */
export const CARD_STOP_CALLS: readonly CardStopKind[] = ['waits'];

/** The kinds whose answer may be no line at all (`alike`: another decision needs nothing): their reason ends as a call's does. */
export const CARD_STOP_MAYBE: readonly CardStopKind[] = ['alike'];

/** A thing that asks for no line to write (CARD_STOP_CALLS, CARD_STOP_MAYBE): the reason's end says so (cardStopEnd `calls`). */
export const asksNoLine = (kind: CardStopKind): boolean => CARD_STOP_CALLS.includes(kind) || CARD_STOP_MAYBE.includes(kind);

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

/** One hold per place as the line wrote it (`attr`), as every other hold keys on its value: a new wrong value is held anew. */
export const saidNudgeKey = (r: Pick<SaidRefusal, 'thread' | 'what' | 'attr'>): string => `said:${r.thread}:${r.what}:${r.attr}`;

/**
 * The places a line names that the turn end's write would refuse, on the file as it stands: none with
 * threads_reply_said or threads_requests off (the line is read and held as before), and none for a
 * decision line (see the header). Pure but for the switches.
 */
export function placeRefusedAtStop(file: ThreadsFile, c: CardTag): SaidRefusal[] {
  if (c.state === 'needs' || !threadsRequestsNow()) return [];
  const said = saidLinesNow([c])?.[0];
  return said ? saidRefusedNow(file.threads, said) : [];
}

async function check(sid: string, tail: string, nowMs: number, turn: { gaveUp: boolean }): Promise<CardStop | null> {
  // When the turn before this one ended, read before any await: a check that outlives the hook's
  // wait runs on after this turn's end is noted (session-hooks/builtins.ts noteTurnEnd), and read
  // then the bound would be this turn's own end, older than none of its ops (review 2026-12-02).
  const prevMem = lastTurnEnd(sid);
  const win = windowNow(sid);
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
  // Read with the turn's end's options (card-read-now.ts), so a line the end takes is never held here; state="update" reads as working.
  const shaped = readCardTags(tail, cardReadNow(replyIsCard));
  const read = replyIsCard ? { ...shaped, cards: shaped.cards.map(({ part, ...c }) => ({ ...c, ...(part ? { part: WORDS_ABOVE } : {}) })) } : shaped;
  const { readThreads } = await import('./threads-store.js');
  const file = await readThreads(taskId);
  // His lines still in the session's queue: this turn never read them (reply-queued.ts).
  const queued = await queuedLines(sid);
  // Every message of the turn so far: a line in any of them places his thread (the turn's end reads them all:
  // thread-for-now.ts settleForNow) and, with threads_reply_is_card (whose end writes them all), names it.
  const turnLines = turnLinesSoFar(sid, win, file, replyIsCard);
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
  // threads_reply_said: the places of the lines it writes that the store refused, handed on for the turn's end to tell.
  const saidOut: SaidRefusal[] = [];
  const named = new Set<string>();
  // threads_reply_said: a place the turn end's write would refuse holds the turn once per value written (SAID_NUDGES); its
  // line is held as written for the turn's end, which writes it (the caller pushes it to `good`), nothing of it written here.
  // `on`/`as`: a line held for its apart split is tried on the split made on a copy, and named as the session wrote it (so its holds count once).
  const placeHeld = (c: CardTag, on: ThreadsFile = file, as = c.thread): boolean => {
    const rs = placeRefusedAtStop(on, c).map((r) => ({ ...r, thread: as })).filter((r) => (nudged.get(`${taskId}:${saidNudgeKey(r)}`) ?? 0) < SAID_NUDGES);
    for (const r of rs) things.push({ key: saidNudgeKey(r), kind: 'said', thread: as, line: CARD_STOP_LINES.said(r) });
    return rs.length > 0;
  };
  // threads_apart_own_card: a line its card's record names speaks for that card; one that would split its card is held for the turn's end, which splits
  // first (reply-card-apart.ts): its trials run here on the split made on a copy (a refusal still holds the turn), only its writes wait (review r23-B3 M-b).
  const { now, due: apartDue } = await (await import('./reply-card-apart.js')).apartAtStop(file, (await import('./reply-card-named.js')).namedLinesNow(cardsNow(file, read.cards)), sid, fenceTurn(replyTurnOf(sid, task, nowMs, rec), file, queued), `task:${taskId}`, new Date(nowMs).toISOString());
  // Begun first, so its model read runs beside the writes below; it may outlast this check (done-read.ts).
  // With threads_reply_is_card on the card is the reply, which the shape does not hold: the turn's end reads it. A line held for its split is read there, on its new card.
  const doneRead = startDoneRead(taskId, sid, file.threads, replyIsCard ? [] : now.filter((c) => !apartDue.has(c)), turn);
  // A line for a thread another node holds, any node, is written there at the turn's end (card-line-below.ts).
  // Every foreign id of the turn in one pass (thread-elsewhere.ts holdersOf); each line is judged as the turn's end writes it (belowAtStop).
  const foreign = [...new Set(now.filter((c) => notOpenReason(file, c.thread) && !file.threads.some((t) => t.id === c.thread && !t.movedTo)).map((c) => c.thread))];
  const belowMod = foreign.length ? await import('./card-line-below.js') : undefined;
  const holders = belowMod ? await (await import('./thread-elsewhere.js')).holdersOf(taskId, foreign) : new Map<string, { node: string; thread: OrgThread } | null>();
  for (const c of now) {
    named.add(c.thread);
    const gone = notOpenReason(file, c.thread);
    const there = gone ? holders.get(c.thread) ?? null : null;
    const no = there && (mergeLineRefused(c) ? { kind: 'merge' as const, why: mergeLineRefusal(c.thread, c.merge!) } : await belowMod!.belowAtStop(taskId, there, c, nowMs));
    if (there && !no) { good.push(c); continue; }
    if (no && no.kind === 'tldr') { things.push({ key: `tldr:${c.thread}`, kind: 'tldr', thread: c.thread, line: CARD_STOP_LINES.tldr(no.why) }); continue; }
    if (no && no.kind === 'close') { things.push({ key: `close:${closeKey(c)}`, kind: 'close', thread: c.thread, line: CARD_STOP_LINES.close(c.thread, no.why) }); continue; }
    if (no && no.kind === 'merge') { things.push({ key: `merge:${c.thread}:${c.merge}`, kind: 'merge', thread: c.thread, line: CARD_STOP_LINES.merge(c.thread, no.why) }); continue; }
    if (no) { things.push({ key: `${no.kind === 'waits' ? 'waits' : 'gone'}:${c.thread}`, kind: 'gone', thread: c.thread, line: CARD_STOP_LINES.gone(no.why) }); continue; }
    if (gone) { things.push({ key: `gone:${c.thread}`, kind: 'gone', thread: c.thread, line: CARD_STOP_LINES.gone(gone) }); continue; }
    // Held for its split: tried where the turn's end writes it (the new card, or this one when the split is refused), never written here.
    const apartHeld = apartDue.has(c);
    const tried = apartDue.get(c) ?? { file, card: c };
    // threads_explicit_open: a TL;DR that says its title again or names nothing of the thread goes back now (thread-tldr-check.ts).
    const tldrWhy = !c.merge && c.latest ? tldrRefusalOn(tried.file, tried.card.thread, c.latest) : null;
    if (tldrWhy) { things.push({ key: `tldr:${c.thread}`, kind: 'tldr', thread: c.thread, line: CARD_STOP_LINES.tldr(tldrWhy) }); continue; }
    // He asked to close it, in his own words on the line: closed here, by the store's own rules.
    if (closesNow(c)) {
      // Held for its place: written at the turn's end (its closeKey stays out of `asked`), which refuses the place and tells it.
      if (placeHeld(tried.card, tried.file, c.thread) || apartHeld) { good.push(c); continue; }
      // The turn's end stopped waiting for this check: it writes nothing more (reply-card.ts stopCheckLive).
      if (!stopCheckLive(sid, turn)) continue;
      noteStopWrite(sid, turn, closeKey(c), true);
      try {
        await applyCloseCard(taskId, sid, c, saidOut);
        asked.push(closeKey(c));
      } catch (err) {
        things.push({ key: `close:${closeKey(c)}`, kind: 'close', thread: c.thread, line: CARD_STOP_LINES.close(c.thread, errorText(err)) });
        continue;
      } finally { noteStopWrite(sid, turn, closeKey(c), false); }
      good.push(c);
      continue;
    }
    // A line that says a decision still before him is over: never written, and never dropped unsaid.
    if (!c.merge && endsDecision(c.state) && tried.file.threads.find((t) => t.id === tried.card.thread)?.state === 'needs') {
      things.push({ key: `waits:${c.thread}`, kind: 'waits', thread: c.thread, line: CARD_STOP_LINES.waits(c.thread) });
      continue;
    }
    // A merge inside the task's own Threads is tried on a copy (this reply answers his question on the thread it merges: thread-question.ts
    // questionAnswered); one across its tree is judged where it is written. threads_explicit_open: one he did not ask for goes back now.
    if (c.merge && file.threads.some((t) => t.id === c.merge)) {
      try { if (mergeLineRefused(c)) throw new Error(mergeLineRefusal(c.thread, c.merge)); mergeThreads(file, c.thread, c.merge, `task:${taskId}`, new Date(nowMs).toISOString(), { replyTurn: fenceTurn(replyTurnOf(sid, task, nowMs, rec), file, queued), ...(c.words ? { userWords: c.words } : {}) }); } catch (err) {
        // threads_join_later: a join refused only because its target waits on his decision is kept now, whatever the reply becomes, and told as kept.
        const kept = await (await import('./threads-store.js')).rememberRefusedJoin(taskId, err).catch(() => null);
        things.push({ key: `merge:${c.thread}:${c.merge}`, kind: 'merge', thread: c.thread, line: CARD_STOP_LINES.merge(c.thread, kept ?? errorText(err)) });
        continue;
      }
    }
    // threads_layers: a line's under="..." is tried as the store would write it (its own layer refusals, thread-under.ts).
    const underWhy = c.under && !c.merge ? underRefusal(tried.file, tried.card.thread, c.under, `task:${taskId}`, new Date(nowMs).toISOString())?.replaceAll(tried.card.thread, () => c.thread) ?? null : null;
    // One he closed himself holds no turn: the turn's end tells it once (thread-under.ts underHisClose), as a line aimed at it.
    if (underWhy && underHisClose(file, c.under!)) continue;
    if (underWhy) { things.push({ key: `under:${c.thread}:${c.under}`, kind: 'under', thread: c.thread, line: CARD_STOP_LINES.under(c.thread, underWhy) }); continue; }
    if (placeHeld(tried.card, tried.file, c.thread) || apartHeld) { good.push(c); continue; }
    // threads_reply_is_card: a decision with no summary of its own takes the reply's words as its description, which the
    // shape does not hold (above the line, or the turn's last message with words: reply-card-earlier.ts): written at the turn's end.
    if (replyIsCard && c.state === 'needs' && !c.summary?.trim()) { good.push(c); continue; }
    // A decision a merge line carried is written with that merge at the turn's end, only when it goes through (lib/card-merge-line.ts).
    if (c.rides) { good.push(c); continue; }
    // A decision already up with these words and choices stands as it is (an earlier turn's line, repeated).
    if (c.state === 'needs' && !upAlready(file.threads, c)) {
      // The turn's end stopped waiting for this check: it writes nothing more, the turn's end writes it.
      if (!stopCheckLive(sid, turn)) continue;
      // While it is written (its whole-card read can outlast this check's time) the turn's end waits for it (reply-card.ts).
      noteStopWrite(sid, turn, needsKey(c), true);
      try {
        // The session's own op of this turn stands: nothing is written, and the turn's end tells the line (reply-card-op.ts).
        // reply_turn_threads: the decision it puts up is linked to this turn's reply (turn-wrote.ts), at the check's own time.
        if (!(await writtenByTurn({ sid, at: new Date(nowMs).toISOString() }, () => applyNeedsCard(taskId, sid, c, turnBound(sid, prevEnd), saidOut))).yielded) asked.push(needsKey(c));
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
  // A decision line alike the task's own open ask with no certain id joining them: asked once which it is (ask-alike.ts).
  const openAsk = (await import('./card-decision.js')).openTaskAsk(task.status_report);
  for (const c of openAsk ? good : []) {
    if (c.state !== 'needs' || c.merge || c.rides) continue;
    const a = alikeOpenAsk(file.threads, c, openAsk);
    const key = a && alikeStopKey(c.thread, a.id);
    if (a && key && (nudged.get(`${taskId}:${key}`) ?? 0) < ALIKE_NUDGES) things.push({ key, kind: 'alike', thread: c.thread, line: CARD_STOP_LINES.alike(c.thread, a) });
  }
  // A held line never carries the shape's stand-in for its part: the turn's end has the words, or none.
  holdCards(sid, good.map(({ part: _p, ...c }) => c), asked, nowMs, turn, refusedNeeds, saidOut);
  // Held once each: one this check already named goes to the turn end's judge (thread-for-now.ts).
  for (const h of forNowAtStop(file, [...now, ...turnLines.map((l) => l.card)], sid, readBefore(sid, task.status_report))) if (!nudged.has(`${taskId}:fornow:${h.thread.id}`)) things.push({ key: `fornow:${h.thread.id}`, kind: 'forNow', thread: h.thread.id, line: CARD_STOP_LINES.forNow(h) });
  // threads_reply_is_card: a line may stand anywhere, and the shape holds only the reply's last lines,
  // so a line owed is asked only when the shape is the whole reply (the status question asks the rest).
  const owedKnown = !replyIsCard || tail.split('\n').length < SHAPE_LINES;
  const from = owedFrom(sid, task, nowMs, rec);
  for (const t of file.threads) {
    if (!owedKnown) break;
    // A line for it that was not read is named above already; a chat-only thread owes none (threads_chat_first: thread-agent-files.ts owesNoLine).
    if (owesNoLine(t) || t.closed || t.movedTo || named.has(t.id) || things.some((x) => x.thread === t.id) || read.unread.some((u) => u.thread === t.id) || read.errors.some((e) => e.includes(t.id))) continue;
    const m = owedMessage(t, sid, nowMs, from, (x) => queuedUnread(t, queued, x));
    if (!m) continue;
    // Only what came after his message reached the turn answers it: an earlier message's line (threads_reply_is_card), or a write of the thread.
    const reached = reachedTurn(win, m);
    if (replyIsCard && turnLines.some((l) => l.card.thread === t.id && cameAfter(reached, l.seq))) continue;
    if (wroteSince(t, sid, m, { after: prevEnd, reached })) continue;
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
  const open = things.filter((x) => (nudged.get(`${taskId}:${x.key}`) ?? 0) < MAX_CARD_NUDGES).slice(0, 8);
  // A line for no open thread, or for no thread at all, has nothing to write in its place: it holds no turn by itself.
  const due = open.some((x) => !CARD_STOP_NO_HOLD.includes(x.kind)) ? open : [];
  for (const x of due) { nudged.set(`${taskId}:${x.key}`, (nudged.get(`${taskId}:${x.key}`) ?? 0) + 1); if (x.kind === 'alike') noteAlikeSentBack(taskId, x.key); }
  // Only a verdict that goes back now counts as sent; the turn's end tells the rest (past its sends, or nothing held the turn).
  sentAtStop(done, due.flatMap((x) => (x.kind === 'nothing' && x.thread ? [x.thread] : [])));
  // What else goes back now marks nothing said: its hook may time out at the CLI, so the turn's end tells it too
  // (reply-card-told.ts); a Done check verdict sent back now is not told again (done-read.ts), as its line asks once.
  // A long-running server: forget the oldest names.
  while (nudged.size > 2000) nudged.delete(nudged.keys().next().value as string);
  return { reason: due.length ? cardStopReason(due.map((x) => x.line), due.filter((x) => asksNoLine(x.kind)).length) : null, threads: [...new Set(due.flatMap((x) => (x.thread ? [x.thread] : [])))] };
}

/**
 * `tail`: the reply's last lines as the Stop hook sent them (absent: a hook that sends none, so
 * nothing is checked). Null when this session writes no card lines, or the check could not finish in time.
 */
export async function cardLinesAtStop(callerSid: string | undefined, tail: unknown, nowMs = Date.now()): Promise<CardStop | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid || typeof tail !== 'string') return null;
  // A later Stop check proves the session heard what an earlier one sent back (done-read.ts toldAtStop).
  stopCheckHeard(sid);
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
