/**
 * A reply's card lines, written to the threads they name
 * (lib/card-tag.ts reads the lines). The tag is part of the reply's own text, so one reply
 * serves both the session's reader and the thread, with no second write by the model.
 *
 * When a node's turn ends, Walnut reads the lines off the turn's own last words (reply-card-turn.ts
 * starts the write in the step that arms the status question, which waits for it) and applies each
 * line through the code that already owns the write, never a second copy of its rules:
 *  - working, waiting, answered, done: exactly a line of the status question (sessions/
 *    status-threads.ts applyThreadLines: planThreadWrites, patchForLine, lineMay and the rest), with
 *    its title and its "user reacted" mark under the same conditions the question's lines have;
 *  - needs: the thread_update op's own write (threads-store.ts patchThread), so every refusal of
 *    that op holds (user_kind, returned_ask),
 *    and a new decision opens its own thread (reply-card-decision.ts);
 *  - merge: thread_update merge_into (thread-tree-merge.ts, threads-store.ts mergeThread);
 *  - under (threads_layers): thread_update branch_of, the store's own write and refusals
 *    (threads-store.ts patchThread; thread-under.ts), beside the line's state.
 * A thread a line spoke for is not asked about by the status question of that turn
 * (sessions/status-thread-carded.ts); every other open thread still is, so a line left out loses
 * nothing. The leader only: a replica keeps no Threads.
 *
 * A line is written from what the reply saw: a user message the session has not answered when
 * the turn ends (its line is still in the session's queue, or it was filed after the turn's end)
 * fences the line out of its thread, as a message newer than the question does for a status line
 * (status-threads.ts movedSince). Unsure counts as unseen: a thread fenced out is asked about by
 * the status question, as with the switch off. The session's "running" mark is not read: it still
 * says running for a moment after every turn's end, which fenced every line out.
 */
import { log } from '../../logging/index.js';
import { clearHeld, holdsCards, stopCheckDone, takeHeld } from './reply-card-held.js';
import { turnDecisions } from './reply-held-decision.js'; import { hostHandOffWait } from '../host-handoff-wait.js';
import { readCardTags, type CardTag } from '../../lib/card-tag.js';
import { readTurnBlocks } from '../../lib/card-turn-blocks.js'; import { turnJoinsRow, turnPairsRow, turnReplyTexts } from '../../lib/card-turn.js';
import { afterTheLines, arrivedIn, heldToTheirTime, type Arrived } from './turn-arrivals.js'; import type { TurnWindow } from '../session-hooks/turn-window.js';
import type { Task } from '../types.js'; import { applyCloseCard, applyNeedsCard, asksStanding, cardsNow, cardsNowRead, closesNow, droppedWhy, lineSlot, needsKey, passedOverBy, unclosed, upAlready, turnLinesNow } from './reply-card-decision.js';
import { applyThreadLines } from '../sessions/status-threads.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { partRefusals } from './reply-card-part.js';
import { linesLostTold, readRefusals, refusal, lineAnswers, resetToldRefusals, tellRefusals, unwrittenRefusals, type CardRefusal, type LineRefusal } from './reply-card-told.js';
import { unwrittenOf, type LineOutcome, type LineUnwritten } from '../sessions/status-thread-line.js';
import { noteCarded, queueCardWrite } from '../sessions/status-thread-carded.js';
import { cardStreamNow } from './card-stream-switch.js';
import { saidOfLines, withAnswered, withStored } from './reply-said.js';
import type { SaidRefusal } from './thread-requests-said.js'; import { oneQuestions } from './ask-words.js'; import { namesNoQuestion } from '../../lib/card-question.js'; import { dropAnswered } from './unnamed-answer.js'; import { idsLeft } from './request-by-id.js'; import { sameChoices, saysSame, showsNoChoices } from './reply-card-asks.js';
import { cardReadNow } from './card-read-now.js';
import { earlierLines, type GivenHow, type LooseWords } from './reply-card-earlier.js';
import { linesOff, noteLinesNotRead } from './reply-card-unread.js';
import { noteTurnCardsRead } from './turn-cards-read.js';
import { pressesInTurn, readOfHis, turnMessages, type ReadOfHis } from './reply-part.js';
import { noteLinesSpoken } from './lines-spoken.js';
import { writtenAsOne } from './thread-filings.js';
import { cardLines } from './reply-card-lines.js';
import { linesAnswering, writeAnswers } from './reply-card-answers.js';
import { sawMessage, seenUpTo, type ReplySaw } from './reply-card-saw.js';
import { reactsOnly, turnLeftAt } from './message-reactions.js';
import { keepsThreads } from './keeps-threads.js';
import { closedByHim } from './thread-closed-by.js';
import { goesOnAsks, readByHisWords } from './thread-goes-on.js';
import { threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';
import type { CardReact } from '../../lib/card-react.js';
import { underAlready, underHisClose } from './thread-under.js';
import { opWroteThisTurn, writeStaysUp, resetLineWrote, turnBound, type TurnBound } from './reply-card-op.js';
import type { ReplyTurn } from './thread-question.js';
import { beforeOwnReply, type TurnOwn } from './thread-answer-write.js';
import type { ForNowTurn } from './thread-for-now.js';
import { fenceTurn, fencedTurn, notRead, queuedLines } from './reply-queued.js';
import { keepReadMark, noteRead, noteTurnRead, readBefore, replyTurnOf, resetReadMarks, turnAgain, type ReadMarkRecord } from './reply-turn-read.js';
import { turnThreadsOn, writtenByTurn } from './turn-wrote.js'; import { givenBy, noteLinesTold } from './lines-told.js';
import { noteEndRead } from '../sessions/turn-ends.js';
import { turnReadOf, type HisRows } from './turn-read-his.js';
import { endCardWrite, saidAgain } from './reply-card-end.js';
import { endReplyRow, lateRowFor, type LateReplyRow } from './turn-lines-durable.js';
import { endOutrun, heardAgain, noteEndWritten, olderEndLines, resetTurnEndsHeard, turnEndWords, writtenSince } from './turn-end-late.js';
export { turnEndWords } from './turn-end-late.js';

export type { CardRefusal } from './reply-card-told.js';
export { cardLines } from './reply-card-lines.js';
export { opWroteThisTurn } from './reply-card-op.js';
export { holdCards, noteStopCheck } from './reply-card-held.js';
export { readBefore, replyTurnOf, type ReadMarkRecord } from './reply-turn-read.js';
export { seenUpTo, type ReplySaw } from './reply-card-saw.js';
/** Tests only. */
export function resetHeldCards(): void { clearHeld(); resetReadMarks(); resetLineWrote(); resetToldRefusals(); resetTurnEndsHeard(); }

/**
 * Apply the card lines of the reply that ended `task`'s turn. Merges first (the thread is gone after
 * one), then decisions, then the state lines in one write. `endedAt`: when the turn ended (a message
 * of his filed later was never seen). `wordless`: a turn end announced with no words, so with no
 * line held for it nothing is known and what the last turn spoke for stands. Every line that was not
 * written goes to `refuse`, and all of them to tellRefusals at the end, which logs and tells each to
 * the session (reply-card-told.ts; tests/core/org/reply-card-told-guard.test.ts). A write that throws
 * part way loses none of it: what was collected is told and logged all the same, with the error on
 * the row (review 2026-11-30). Never throws; answers what was written and what was not, with why.
 */
export async function applyReplyCards(input: { task: Task; sessionId: string; reply: string | undefined; replies?: readonly string[]; replyIds?: readonly string[]; window?: TurnWindow; now?: number; endedAt?: string; wordless?: boolean; again?: string; turn?: ReplyTurn; prevEndedAt?: string; /** When the end read before this one was, with work still open or not (turn-ends.ts noteEndRead); none given: `prevEndedAt`. */ turnSince?: string; record?: ReadMarkRecord | null; trace?: string; outrun?: boolean; earlierUnread?: boolean; replyRow?: LateReplyRow; forNow?: ForNowTurn }): Promise<{ applied: string[]; refused: CardRefusal[]; notes: CardRefusal[]; opened: Array<{ from: string; thread: string }>; held?: CardTag[] }> {
  const { task, sessionId } = input;
  const refused: LineRefusal[] = [];
  const refuse = (...rs: LineRefusal[]): void => { refused.push(...rs); };
  const wrote: CardsWritten = { applied: [], opened: [] };
  // The state lines that wrote nothing, and why, for the row below (status-thread-line.ts).
  const unwritten: LineUnwritten[] = [];
  // Set once the lines are read: from then on what was collected is told and logged, whatever throws.
  let read: ReturnType<typeof readCardTags> | null = null;
  let cards: CardTag[] = [];
  let error: string | undefined;
  let answered: ReturnType<typeof lineAnswers> = { refused: [], notes: [] };
  let pairsRow: ReturnType<typeof turnPairsRow> & ReturnType<typeof turnJoinsRow> = {};
  try {
    if (await linesOff(task, sessionId, input)) return { applied: [], refused: [], notes: [], opened: [] };
    // Whether a Stop check of this turn reached Walnut (it holds lines, or still reads them): taken before the wait forgets it.
    const checked = holdsCards(sessionId);
    await stopCheckDone(sessionId);
    const mine = takeHeld(sessionId, input.now ?? Date.now()); if (mine.cards.length) wrote.held = mine.cards; // the turn end's placing reads them too (thread-for-now.ts ForNowTurn `held`)
    // Every message of the turn is read, oldest first, the reply last; an opening line's words may end in a later one (card-turn.ts).
    let { reads, of } = readTurnBlocks(turnReplyTexts(input), cardReadNow());
    // Where his messages reached the turn, between which of its messages (turn-arrivals.ts).
    const arrived = arrivedIn(input.window, of.at(-1)! + 1), bare: string[] = [], stale: string[] = [], given = { arrived, end: input.endedAt ?? new Date(input.now ?? Date.now()).toISOString(), ...(input.turn?.after ? { readTo: input.turn.after } : {}), bare, stale } as GivenHow & { end: string; readTo?: string };
    read = reads[reads.length - 1];
    pairsRow = turnPairsRow(reads);
    // Card lines with no check before the turn's end (a Stop hook that timed out, an older hook): one row each, so the gap is counted.
    if (read.tagged && !checked) log.task.info('reply card lines: no stop check this turn', { taskId: task.id, sessionId, lines: read.cards.length });
    // Lines that could not be read, and lines with a placeholder where the thread id belongs.
    refuse(...readRefusals(reads)); if (input.earlierUnread) refuse(refusal.turnUnread(input.endedAt ?? new Date(input.now ?? Date.now()).toISOString()));
    const store = await import('./threads-store.js');
    // Each line as it names a thread now (an id a merge put under another thread names that one).
    let nowFile = await store.readThreads(task.id);
    // His words on a line that are about a decision of its thread close nothing (reply-card-answers.ts).
    reads = reads.map((r) => ({ ...r, cards: linesAnswering(nowFile, r.cards) })); read = reads[reads.length - 1]; mine.cards = linesAnswering(nowFile, mine.cards);
    pairsRow = { ...pairsRow, ...turnJoinsRow(turnLinesNow(nowFile, reads)) };
    const saidNow = cardsNowRead(nowFile, read.cards);
    const said = saidNow.cards;
    // A newer message's line gives the state and latest for a thread two name, the check's held lines lose to all (2026-12-03: a turn of two messages for one thread read the second only), over a line of its own kind only (lineSlot): a merge-only line keeps the earlier state line, written on the target after the merge (writeCards).
    const blocks = reads.slice(0, -1).map((r) => r.cards);
    // A pair that went wrong in the turn (lib/card-pairs.ts), its words on no card, and what a read line said that is not written (lib/card-merge-line.ts): told once.
    refuse(...reads.flatMap((r) => [...(r.faults ?? []), ...(r.notes ?? [])]).map((f) => refusal.opening(f.error, f.thread)));
    // What a line got wrong beside what it says: it is written without that, and what he still needs of it is asked for alone.
    refuse(...partRefusals(reads.flatMap((r) => r.left ?? [])));
    const last = new Set(said.map(lineSlot));
    const earlier = earlierLines(nowFile, blocks).filter((c) => !last.has(lineSlot(c)));
    if (earlier.length) log.task.info('reply card lines: read from every message of the turn', { taskId: task.id, sessionId, messages: blocks.length + 1, threads: earlier.map((c) => c.thread) });
    const spoken = new Set([...last, ...earlier.map(lineSlot)]);
    cards = [...cardsNow(nowFile, mine.cards).filter((c) => !spoken.has(lineSlot(c))), ...earlier, ...said]; // across messages a merge keeps its own slot (lineSlot; carrier rule F2): slotsAmong holds within one message only
    // Each line has the turn's words for its thread, every message's and those of a merge done already (reply-card-merged.ts turnWordsNow); a merge= he did not ask for files its words on its own thread.
    if (!input.wordless && input.replies?.length) ({ cards, reads } = (await import('./reply-card-earlier.js')).withMergeWords(cards, reads, input.replies, nowFile, given));
    // His chat messages they answer count as on their card already, so each answer goes to its own question: one of an earlier turn is put there now (thread-chat-back.ts), this turn's join below.
    const placesHis = !input.outrun || !!input.turn?.read; // an outrun end places the messages it read itself, where they are named (turn-read-his.ts)
    const his = input.forNow && !input.wordless && placesHis ? await (await import('./thread-chat-back.js')).chatAsFiled(task.id, sessionId, nowFile, [{ cards: mine.cards }, ...reads], input.turn) : { file: nowFile, asFiled: nowFile }; nowFile = his.file;
    Object.assign(given, { held: await (await import('./card-line-below.js')).heldByOthers(task.id, nowFile, [...cards, ...reads.flatMap((r) => r.cards)]) });
    reads = heldToTheirTime(his.asFiled, reads, of, arrived, given);
    cards = (await import('./reply-card-merged.js')).turnWordsNow(his.asFiled, cards, reads, refuse, input.endedAt);
    // Where this turn began, read before its own reading is noted, and the cards other tasks hold that it wrote.
    const began = input.turn ?? replyTurnOf(sessionId, input.endedAt ? Date.parse(input.endedAt) : input.now ?? Date.now(), input.record), held: OrgThread[] = [];
    // A card with no words of its own takes the words the turn gave its thread, from the turn's messages its end hook carries (reply-card-earlier.ts).
    if (!input.wordless && input.replies?.length) cards = (await import('./reply-card-earlier.js')).withEarlierParts(cards, input.replies, nowFile, given); const unread = afterTheLines(nowFile, reads, of, arrived, mine.cards), loose = input.wordless ? [] : (await import('./reply-card-earlier.js')).markedWords(turnReplyTexts(input).map((x) => x ?? ''));
    // What this turn's end saw of his messages: its lines are written from it, and the next turn's check owes none for them.
    const saw: ReplySaw = { queued: await queuedLines(sessionId, input.trace !== undefined ? { trace: input.trace, ...(input.endedAt ? { endedAt: input.endedAt } : {}) } : {}), ...(input.endedAt ? { endedAt: input.endedAt } : {}), unread }, readAll: ReplySaw = { ...saw, unread: undefined };
    // A line that ends a matter he waits on with no word for him: the matter goes on and the session is told at once (reply-card-told.ts). So it is told of words of the turn on no card, beside a line with none.
    if (bare.length || stale.length) {
      const left = (await import('./reply-card-earlier.js')).leftOpen(cards, [...bare, ...stale], [...nowFile.threads, ...(given.held ?? [])], (t) => t.messages.filter((m) => sawMessage(t, m, readAll)));
      cards = left.cards; if (bare.length || left.his.length) refuse(refusal.noWords([...new Set([...bare, ...left.open])], left.his));
    }
    cards = await (await import('./card-line-below.js')).linesForBelow(task, sessionId, cards, refuse, { ...(input.endedAt ? { at: input.endedAt } : {}), ...(input.outrun ? { outrun: true } : {}), ...(input.trace !== undefined ? { trace: input.trace } : {}), op: turnBound(sessionId, input.turnSince ?? input.prevEndedAt), turn: began, held, unread }); // threads_explicit_open: a line for a thread below is written there
    // A decision line that could not be read is named by every status question too, until a line for it is written (status-thread-asked.ts).
    if (read.unread.length) (await import('./reply-card-stop.js')).noteUnreadDecisions(task.id, nowFile, read.unread, new Set(cards.map((c) => c.thread)));
    // What this reply answers, read before its own reading is noted (a merge line of his question).
    // His messages still queued are named on it, so no merge of this reply reads them answered (reply-queued.ts fenceTurn).
    const turn = fenceTurn(began, nowFile, saw.queued);
    const newer = input.outrun && input.endedAt ? writtenSince(nowFile, input.endedAt) : undefined;
    // threads_apart_own_card: his tangent a line marks apart leaves for its own card first, and every line of the turn names it (reply-card-apart.ts apartFirst).
    const apart = await (await import('./reply-card-apart.js')).apartFirst(task.id, sessionId, { cards, blocks, reads }, turn, newer, refuse); if (apart) ({ cards, reads, file: nowFile } = apart);
    // His words of this turn join the thread its lines write before they are written, so the answer goes under them (thread-chat-first.ts joinBeforeLines).
    const { forNow } = input, placed = reads;
    const joinHis = forNow && turn && !input.wordless && placesHis
      ? async (file: ThreadsFile, decided = false, opens?: ReadonlySet<string>): Promise<ThreadsFile> => {
        forNow.turn = turn;
        const now = opens ? await (await import('./thread-chat-back.js')).chatLinesBack(task.id, sessionId, file, [{ cards: mine.cards }, ...placed], opens) : file;
        return (await (await import('./thread-chat-first.js')).joinBeforeLines(forNow, now.threads, [{ cards: mine.cards }, ...placed], decided, opens)) ? store.readThreads(task.id) : now;
      } : undefined;
    if (joinHis) {
      // A line that names a chat-only message of his by number, as it reads once that message is on its thread (reply-card-named-chat.ts).
      const named = (await import('./reply-card-named-chat.js')).linesNamingChat(nowFile, sessionId, [{ cards: mine.cards }, ...placed]), told: SaidRefusal[] = [];
      nowFile = await joinHis(nowFile);
      const read = named(nowFile);
      cards = cards.map((c) => read(c, told)); reads = reads.map((r) => ({ ...r, cards: r.cards.map((c) => read(c)) }));
      refuse(...told.map((r) => ({ ...refusal.said(r), notice: true as const })));
    }
    const asRead = (await import('./request-place.js')).requestLines(nowFile, [...cards, ...reads.flatMap((r) => r.cards)], (t) => turnMessages(t, turn, (m) => sawMessage(t, m, readAll))); cards = cards.map(asRead); reads = reads.map((r) => ({ ...r, cards: r.cards.map(asRead) }));
    if (!input.wordless) {
      const file = await store.readThreads(task.id), moved = noteRead(sessionId, { ...file, threads: [...file.threads, ...held] }, (t, m) => sawMessage(t, m, readAll));
      // The mark is kept on the session's record too, for the turn after a restart (reply-turn-read.ts).
      if (moved) await keepReadMark(sessionId, moved);
    }
    // Ids no message of his on the card has (request-by-id.ts); and two lines of the reply that named one thread, one of them by an id merged into it: one was written.
    refuse(...cards.flatMap((c) => idsLeft({ id: c.thread }, c)).map(refusal.said), ...saidNow.dropped.map((d) => refusal.unread(droppedWhy(d), d.thread)));
    // The turn's own chat messages: an answer the Threads read filed from one of them is this turn's (thread-answer-write.ts earlierTurnAnswer).
    const own: TurnOwn = { ids: input.replyIds ?? [], texts: [...(input.replies ?? []), ...(input.reply ? [input.reply] : [])] };
    // reply_turn_threads: the threads these lines wrote are linked to the turn's reply (turn-wrote.ts), at the turn's end.
    // The mark names the turn's reply row (its last streamed message, else the transcript's row of its words: turn-lines-durable.ts endReplyRow; a late end's comes read with its turn, lateTurnMessages replyRow), so no clock places it;
    // It replaces only a mark of the same row: the turn's op and Stop check marks and other replies' marks stay (turn-wrote.ts withMark).
    const endAt = input.endedAt ?? new Date(input.now ?? Date.now()).toISOString();
    const words = await import('./turn-words.js'), lines = words.withGivenWords(nowFile, words.turnLines(nowFile, reads), cards, reads.length);
    const row = cards.length && (await turnThreadsOn()) ? (input.replyRow && !input.replyRow.unread ? lateRowFor(input.replyRow, input) : await endReplyRow(sessionId, { ...(input.replyIds ? { replyIds: input.replyIds } : {}), ...(input.reply ? { words: input.reply } : {}), untilMs: Date.parse(endAt) }, !!input.replyRow?.unread)) : undefined;
    if (cards.length) await writtenByTurn({ sid: sessionId, at: endAt, row, queued: saw.queued, late: unread }, () => writeCards({ reacts: input.wordless || input.outrun ? [] : reads.flatMap((r) => r.reacts ?? []), ...(joinHis ? { joinHis } : {}), loose, arrived, task, sessionId, cards, mine, saw, turn, refuse, refused: () => [...refused], out: wrote, unwritten, lines, own, bound: turnBound(sessionId, input.turnSince ?? input.prevEndedAt), ...(input.again !== undefined ? { again: input.again } : {}), ...(input.prevEndedAt ? { prevEndedAt: input.prevEndedAt } : {}), ...(newer ? { newer } : {}) }));
    const reacts = input.wordless || input.outrun ? [] : reads.flatMap((r) => r.reacts ?? []); // the emoji its lines put on his messages, after the words: they never stand for an answer (message-reactions.ts)
    if (reacts.length) {
      const got = await (await import('./message-reactions.js')).writeReactions(task.id, { reacts, turn, saw: (t, m) => sawMessage(t, m, readAll), at: endAt, by: `task:${task.id}`, alone: turnLeftAt(sessionId, Date.parse(endAt))?.only ?? reactsOnly(input.reply) });
      wrote.applied.push(...got.changed);
      // An emoji of a turn of no words that settled nothing, where messages of his still wait: the agent is told, with the line that would.
      if (got.idle.length) {
        const file = await (await import('./threads-store.js')).readThreads(task.id), { bareDoneWaits, waitsSaid } = await import('./unnamed-answer.js');
        refuse(...got.idle.flatMap((i) => { const t = file.threads.find((y) => y.id === i.thread), which = t ? bareDoneWaits(t as never, i.waits) : []; return which.length ? [refusal.said(waitsSaid(i.thread, { which, how: 'idle' }))] : []; }));
      }
    }
    if (!cards.length && !input.wordless && !input.outrun) noteCarded(task.id, []);
    const put = input.wordless || input.outrun ? [] : (await import('./turn-questions.js')).askedBefore(reads); // a question a later line of its card took off it is told of, never lost
    if (put.length) { const now = await store.readThreads(task.id); refuse(...(await import('./turn-questions.js')).questionsGone(put, [...now.threads, ...await (await import('./card-line-below.js')).heldByOthers(task.id, now, put)])); }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err); if (read ? read.tagged || !!wrote.held?.length : true) refuse(refusal.notApplied(input.endedAt ?? new Date(input.now ?? Date.now()).toISOString()));
    log.task.warn('reply card lines: not applied', { taskId: task.id, sessionId, error });
  } finally {
    if (read || error) {
      const turnEnd = input.endedAt ?? new Date(input.now ?? Date.now()).toISOString();
      const told = await tellRefusals({ taskId: task.id, sessionId, refusals: refused, turnEnd, written: wrote.applied, ...(input.now !== undefined ? { now: input.now } : {}), ...(input.replies && !input.wordless ? { replies: input.replies } : {}) });
      answered = lineAnswers(told);
      // `named`: every thread the lines named, written or not (`applied` holds only those that changed); `pairs`, `inline`, `unclosed`: the turn's openings (lib/card-turn.ts turnPairsRow); `joined`: its joins' counts (turnJoinsRow).
      // threads_card_stream: the pages' live words of this turn wait for this (turn-cards-read.ts).
      if (cardStreamNow()) noteTurnCardsRead(task.id, sessionId);
      if (cards.length || error || pairsRow.unclosed) log.task.info('reply card lines applied', { taskId: task.id, sessionId, lines: cards.length, applied: wrote.applied, ...answered, opened: wrote.opened, errors: read?.errors, unnamed: read?.unnamed, named: [...new Set(cards.map((c) => c.thread))], ...pairsRow, ...(unwritten.length ? { unwritten } : {}), ...(error ? { error } : {}) });
    }
  }
  return { ...wrote, ...answered };
}

/** What a turn end's writes did: the threads they changed, the decisions that opened a thread of their own, and the lines the Stop check left it took (`held`). */
interface CardsWritten { applied: string[]; opened: Array<{ from: string; thread: string }>; held?: CardTag[] }

/**
 * The writes of applyReplyCards for the lines it read: each line that is not written goes to
 * `refuse`, and what is written goes into `out` as it is written, so a throw part way keeps it; its end
 * (reply-card-end.ts) lists every accepted line however it ends, from `refused`: a copy of the refusals.
 */
async function writeCards(x: { reacts: readonly CardReact[]; joinHis?: (file: ThreadsFile, decided?: boolean, opens?: ReadonlySet<string>) => Promise<ThreadsFile>; cards: CardTag[]; mine: { asked: ReadonlySet<string>; said: readonly SaidRefusal[]; early: ReadonlyMap<string, string> }; saw: ReplySaw; turn: ReplyTurn; refuse: (...rs: LineRefusal[]) => void; refused: () => readonly LineRefusal[]; out: CardsWritten; unwritten: LineUnwritten[]; lines: readonly import('./turn-words.js').TurnLine[]; own: TurnOwn; loose: readonly LooseWords[]; arrived: Arrived; task: Task; sessionId: string; bound: TurnBound; again?: string; prevEndedAt?: string; newer?: ReadonlySet<string> }): Promise<void> {
  const { task, sessionId, mine, refuse } = x, began = new Date().toISOString();
  // An end older than a write a newer turn made on a thread: its lines there are not written, only told; its words are still filed (turn-end-late.ts).
  const older = olderEndLines(x.cards, x.newer);
  refuse(...older.refused);
  const { applied, opened } = x.out;
  // The threads the lines spoke for, and those their merge or close closed (listed all the same, reply-card-end.ts).
  let spoke: Array<{ id: string; upTo: string }> = [], done = false;
  // Those whose card said the words of their line already: nothing was filed for them.
  const repeats = new Set<string>();
  const closing = new Set<string>(), unridden = new Set<string>(), hisClose = new Set<string>();
  try {
    const store = await import('./threads-store.js');
    // The node spoke for these threads now, whatever each line comes to: Walnut's own judges leave them alone for this reply (lines-spoken.ts).
    noteLinesSpoken(task.id, older.cards.flatMap((c) => (c.merge ? [c.thread, c.merge] : [c.thread])));
    const by = `task:${task.id}` as const;
    await writeAnswers(task.id, older.cards, applied, refuse); // first: his words that answer a decision
    const saidOut: SaidRefusal[] = [...mine.said]; // the places the store refused, those of a decision stored early first (reply-held-decision.ts)
    // The merge lines first, a line's under= that is his follow-up's merge too (writeMerges); a decision one carried only when it went through (`unridden`).
    const joined = await (await import('./reply-card-merged.js')).writeMerges({ task, sessionId, cards: older.cards, turn: x.turn, applied, closing, refuse, unridden });
    let { cards, all } = await (await import('./reply-card-merged.js')).afterMerges(task.id, older.cards, x.cards, closing, refuse, x.lines, unridden, x.saw.endedAt); // a thread merged now, a merge line's words (reply-card-merged.ts)
    const { turnAnswered } = await import('./answered-in-turn.js'), past = () => turnAnswered(task.id, all, { ...x, early: mine.early, endedAt: x.saw.endedAt }), { others } = await past(); [cards, all] = [others(cards), others(all)]; // a decision he made while the turn ran holds its words, with what he said: no line writes them again
    const { ownPlaces, writeAlso } = await import('./thread-requests-also.js'), end = x.saw.endedAt ?? began, { unread, unsure } = notRead(x.saw.queued, x.saw.unread);
    // Asked before a line of the turn is written, and kept: one that answers his message leaves none to read.
    const heard = new Map<string, ReadOfHis>(), readHis = (t: OrgThread): ReadOfHis => heard.get(t.id) ?? heard.set(t.id, readOfHis(t, turnMessages(t, x.turn, (m) => sawMessage(t, m, x.saw)))).get(t.id)!;
    const also = await writeAlso(task.id, all, end, { said: saidOut, changed: applied }, { ...(x.turn?.after ? { readTo: x.turn.after } : {}), unread, unsure, readHis }); // the turn's answers for other Requests than their line's, and one he wrote after: first, so they stand whatever the line comes to; on a closed card after the line that opens it
    const saidNow = () => withStored(saidOfLines(all).map((s) => (x.turn?.after ? { ...s, readTo: x.turn.after } : s)), also.stored); let saidLines = saidNow(); // each line's word on its reply, for every write its lines make (reply-said.ts)
    // threads_layers: another question of an open thread's matter hangs under it, through thread_update branch_of's own write.
    const unders = cards.filter((y) => y.under && !y.merge && !joined.has(y.thread));
    if (unders.length) {
      const [before, whyOf] = await Promise.all([store.readThreads(task.id), import('./reply-card-apart.js').then((m) => m.hangWhy(unders))]);
      for (const c of unders) {
        const under = threadIdNow(before, c.under!);
        // Under that matter already (a line given again): nothing to write.
        if (underAlready(before.threads, c.thread, under)) continue;
        try {
          await store.patchThread(task.id, c.thread, { branch_of: under }, by, undefined, { ...(saidLines ? { said: saidLines, saidOut } : {}), ...whyOf(c) });
          applied.push(c.thread);
        } catch (err) { refuse(refusal.under(c, err, underHisClose(before, c.under!))); }
      }
    }
    const needs = cards.filter((y) => y.state === 'needs');
    // A decision up with no choices at all, none of its line's nor kept from the one it names: he sees no buttons. A card another task holds is told so where its line is written (card-line-below.ts).
    const toldNoChoices = async (c: CardTag, id: string): Promise<void> => {
      if (c.options?.length) return;
      const up = (await store.readThreads(task.id)).threads.find((t) => t.id === id);
      if (up && showsNoChoices(up)) refuse(refusal.noOptions(up.id, up.ask ?? c.ask ?? ''));
    };
    const current = needs.length ? oneQuestions(await store.readThreads(task.id)).threads : [];
    // The turn's bound: a line yields to the session's own op of this turn (reply-card-op.ts), after a restart too.
    const { bound } = x;
    const yielded: string[] = [];
    const saidByAsk = new Set(needs.filter((c) => current.some((t) => t.id === c.thread && asksStanding(t, c, bound))).map((c) => c.thread)); // that decision again: these words went into it
    const overHim = passedOverBy(current, needs, x.lines.map((l) => l.c), bound); // it only asks again: he still waits for an answer
    for (const c of turnDecisions(mine, needs, current, (t, m) => sawMessage(t, m, x.saw), applied, refuse)) {
      // One stored early (reply-held-decision.ts) is up, but for one the session's own thread_update wrote anew since: the line's words join that.
      const early = mine.asked.has(needsKey(c)) && !(saidByAsk.has(c.thread) && current.some((t) => t.id === c.thread && opWroteThisTurn(t, bound)));
      if (early || upAlready(current, c, bound)) {
        // Up already: no mark of a refusal stays; naming the task's decision id (ask-alike.ts declaresTaskDecision) one card.
        noteLineAsks(task.id, [], [c.thread]); if (c.decisionId) await (await import('./thread-report-ask.js')).declareTaskDecision(task.id, c);
        const left = await (await import('./ask-beside-reply.js')).besideLine(task.id, c.thread, { covers: !!c.covers, sid: sessionId, ...(bound.since ? { since: bound.since } : {}) }); if (left) refuse(refusal.leftUnread(...left));
        applied.push(c.thread); if (!early) saidOut.push(...overHim.get(c.thread) ?? []); // nothing is written, so what the write would tell is told here
        await toldNoChoices(c, c.thread);
        continue;
      }
      try {
        const r = await applyNeedsCard(task.id, sessionId, c, bound, saidOut, x.lines.map((l) => l.c), current.some((t) => t.id === c.thread && pressesInTurn(t, x.turn, (m) => sawMessage(t, m, x.saw))));
        if (r.yielded) { refuse(refusal.yielded(c, !bound.since, r.question, r.unheard)); yielded.push(c.thread); continue; }
        applied.push(c.thread); if (r.beside) refuse(refusal.leftUnread(...r.beside)); if (r.others) refuse(refusal.others(c.thread, ...r.others));
        // A line with no ask= that names the question waiting there (decision="same", or covers where one waits) keeps it (reply-card-decision.ts needsPatch):
        // where its choices change, told that the question stays; any other has its latest= for the question, and is told that.
        const was = current.find((t) => t.id === c.thread), keeps = !!was && saysSame(was, c);
        if (namesNoQuestion(c) && !keeps) refuse(refusal.noAsk(c));
        else if (namesNoQuestion(c) && !sameChoices(was!, c)) refuse(refusal.sameNoAsk(c));
        await toldNoChoices(c, r.opened ?? c.thread);
        // A new decision is its own thread: named, so the status question after this turn lists it.
        if (r.opened) { applied.push(r.opened); opened.push({ from: c.thread, thread: r.opened }); }
      } catch (err) {
        refuse(refusal.needs(c, err, current.some((t) => t.id === c.thread && closedByHim(t)))); // on a thread he closed himself: told once (thread-closed-by.ts closedByHim)
        // A decision that was not written is named by every status question too, until a line for it is (status-thread-asked.ts). Refused with his line quoted, the session has its words now.
        noteLineAsks(task.id, [c.thread], []); noteLinesTold(sessionId, givenBy(err));
      }
    }
    // A thread he asked to close, in his own words on the line: closed as thread_update closes it. One he closed himself, not on a line's words of his, is refused and told once (review r3).
    for (const c of cards.filter(closesNow)) {
      const shut = (await store.readThreads(task.id)).threads.find((t) => t.id === c.thread)?.closed;
      if (shut) { if (shut.by === 'human' && !shut.reacted) { hisClose.add(c.thread); refuse(refusal.close(c, new Error(`${c.thread} is closed (he closed it himself): nothing of this line is written`), true)); } else { applied.push(c.thread); closing.add(c.thread); } continue; }
      try {
        await applyCloseCard(task.id, sessionId, c, end, saidOut);
        applied.push(c.thread);
        closing.add(c.thread);
      } catch (err) { refuse(refusal.close(c, err)); }
    }
    [cards, all] = [cards, all].map((cs) => cs.map((c) => (c.close && closesNow(c) && !closing.has(c.thread) && !hisClose.has(c.thread) ? unclosed(c) : c))) as [CardTag[], CardTag[]]; // a close not made: the answer it ends is still filed
    let nowFile = await store.readThreads(task.id);
    // Every decision and close of the turn stands: what of his words waited for one joins now, so the words filed next find his message.
    nowFile = beforeOwnReply(x.joinHis ? await x.joinHis(nowFile, true) : nowFile, x.own, x.again); // the Threads read may have filed this turn's whole reply first
    const readLines = (of = cards) => cardLines(nowFile, of, x.saw, bound, x.turn, x.newer), { joinHis } = x;
    // His chat line goes on a closed card these lines open too, each block of a card asked by itself, before their words (card-opened-for-line.ts).
    const opens = joinHis && nowFile.threads.some((t) => t.closed && cards.some((c) => c.thread === t.id || c.merge === t.id)) ? (await import('./card-opened-for-line.js')).openedByLines(nowFile, readLines(cards.flatMap((c) => [c, ...(c.also ?? [])])).fields.threads ?? []) : undefined;
    if (joinHis && opens?.size) nowFile = beforeOwnReply(await joinHis(nowFile, true, opens), x.own, x.again);
    const now = await past(); [cards, all] = [now.decisions(cards), now.decisions(all)]; if (all.some((c) => c.also)) [cards, all] = [ownPlaces(nowFile.threads, cards, end, [], unread, readHis), ownPlaces(nowFile.threads, all, end, saidOut, unread, readHis)];
    saidLines = saidNow(); // as the lines read now: a close not made says no done
    // seen="yes": his chat message of this turn reads the thread's last answer before it (thread-goes-on.ts), so the line below is read with that answer behind him.
    const goesOn = goesOnAsks(nowFile, cards, x, (t, m) => sawMessage(t, m, x.saw));
    if (goesOn.length) { refuse(...(await readByHisWords(task.id, goesOn, Date.now())).map((r) => refusal.seen(r.thread, r.why))); nowFile = beforeOwnReply(await store.readThreads(task.id), x.own, x.again); }
    const lines = readLines();
    refuse(...lines.refused);
    spoke = lines.spoke; x.unwritten.push(...lines.unwritten); lines.opWon.forEach((id) => repeats.add(id));
    if (lines.opWon.length) log.task.info('reply card lines: lines that say what the turn\'s own thread_update wrote', { taskId: task.id, sessionId, threads: lines.opWon });
    // No end of an earlier turn known (a first turn, a restart with no report of its own): the op stood, and this says so.
    yielded.push(...lines.refused.filter((r) => r.kind === 'yielded').map((r) => r.thread ?? ''));
    if (!bound.since && (yielded.length || lines.opWon.length)) log.task.info('reply card lines: no earlier turn end known, the session\'s own thread_update stands', { taskId: task.id, sessionId, threads: [...new Set([...yielded, ...lines.opWon])] });
    const said: { outcomes?: LineOutcome[]; said?: SaidRefusal[] } = { said: saidOut };
    // One write to every reader of the node: a page never sees the lines without the answers. Each line's part is the answer under his messages there that the turn answered (reply-part-answers.ts).
    const elsewhere: (() => Promise<void>)[] = [];
    await writtenAsOne(task.id, async () => {
      const changed = Object.keys(lines.fields).length ? await applyThreadLines(task.id, lines.fields, undefined, 'reply card lines', undefined, undefined, said, undefined, withAnswered(saidLines, lines)) : [];
      applied.push(...changed, ...await writeStaysUp(task.id, lines.stays)); await also.opened();
      // Every line whose new words wrote nothing is counted now, before the part answers, so a throw there lists only written lines (told with threads_line_words_current).
      refuse(...unwrittenRefusals(said.outcomes ?? [])); x.unwritten.push(...unwrittenOf(said.outcomes ?? []));
      for (const id of saidAgain(said.outcomes ?? [], cards)) repeats.add(id);
      await (await import('./reply-part-answers.js')).filePartAnswers({ taskId: task.id, sessionId, file: nowFile, cards: now.answering(all), saw: (t, m) => sawMessage(t, m, x.saw) && now.answers(t, m), read: (t, m) => sawMessage(t, m, x.saw), queued: x.saw.queued, turn: x.turn, loose: x.loose, arrived: x.arrived, lines: now.lines, asked: { sid: sessionId, began, since: [began, ...(mine.early?.values() ?? [])].sort()[0]! }, own: x.own, ...(x.again ? { again: x.again } : {}), ...(x.prevEndedAt ? { since: x.prevEndedAt } : {}), ...(saidLines ? { said: saidLines, saidOut } : {}), saidByAsk, overHim: new Set(overHim.keys()), elsewhere: (write) => { elsewhere.push(write); } });
      saidOut.push(...await (await import('./request-words-write.js')).writeRequestWords(task.id, cards, (t, m) => sawMessage(t, m, x.saw), closing, (t) => turnMessages(t, x.turn, (m) => sawMessage(t, m, x.saw)))); // threads_request_response: what a line says of his newest message there
      saidOut.push(...await bareDone(task.id, cards, x.reacts, (t) => turnMessages(t, x.turn, (m) => sawMessage(t, m, x.saw)).map((m) => m.id)));
      if (cards.some((c) => c.state === 'waiting' || c.state === 'done' || c.aside)) refuse(...await (await import('./reply-card-until.js')).writeUntil(task.id, cards, new Set(lines.spoke.map((s) => s.id)), nowFile, x.saw.endedAt)); // a snoozed line has a time: its until, the one that runs, or the default; a done one closes no card he put aside
    }); for (const write of elsewhere) await write(); await also.kept(new Set(lines.stays.map((s) => s.thread))); // words on another node's thread: after, never inside (thread-filings.ts)
    if (saidOut.some((x) => x.what === 'answers')) await dropAnswered(saidOut, async () => (await store.readThreads(task.id)).threads as never); // what the line said last can join two questions as one
    refuse(...saidOut.map(refusal.said)); // a place the store refused, the reply filed by the rule
    done = true;
  } finally {
    await endCardWrite({ taskId: task.id, applied, spoke, refused: x.refused(), unwritten: x.unwritten, closing, repeats, carded: done && !x.newer });
  }
}

/**
 * A turn of `task`'s session ended with these words: start writing its card lines now. Called in
 * the step that arms the turn's status question (session-hooks/builtins.ts), which waits for this
 * write before it lists the threads (status-thread-carded.ts cardsWritten), so the order holds by
 * the code's own sequence. Nothing slower is waited for: the lines are in the words themselves.
 *
 * `settledBy`: no result announced the end, this did (sessions/turn-end-announcers.ts); it is read with the
 * words this server holds of the turn (turnEndWords). With none (`settledOnly`: the sweep after a
 * restart, a settle heard after the result that already read them), nothing is known of that turn's
 * lines, and it is often the turn just written, so what its lines spoke for stands; only lines the
 * check before its end held are written.
 * `endedAt`: when the turn ended, for one heard late. `prevEndedAt`: when the session's turn before
 * this one ended (session-hooks/builtins.ts), so a line yields to the turn's own thread_update.
 * `withheld`: background work is still open; the end is a turn of its own for what its lines join (turn-ends.ts noteEndRead).
 * `turnGen`, `replyIds`: the end's identity (turn-end-late.ts heardAgain: read once). `outrun`: a newer
 * end was known when this one arrived; whether one was written first is judged again in the write
 * (turn-end-late.ts endOutrun): then what was written since stands, parts are still filed, no settle,
 * no read mark moves. `earlierUnread`:
 * a late end's earlier messages no source gave (turn-lines-durable.ts): the session is told.
 * `his`: the lines a late end's transcript has as sent into the session (turn-read-his.ts HisRows).
 * `trace`: the turn end's bus event (its hook payload's traceId): a session a host runs reads the rows
 * that host still held at that very end (host-held-lines.ts), whole threads when none was kept. Returns
 * at once: its promise is that turn as its end saw it (thread-question.ts ReplyTurn; undefined for a
 * wordless end or a task that keeps no Threads), which the caller hands the turn's status question,
 * so the answered check reads that very turn (review 2026-11-30: looked up by time, two short turns
 * under a minute apart gave the first one's check the second's bounds).
 */
export function turnEndedWith(given: { task: Task | null | undefined; sessionId: string; reply: string | undefined; replies?: readonly string[]; replyIds?: readonly string[]; window?: TurnWindow; turnGen?: number; settledBy?: string; settledOnly?: boolean; endedOnError?: boolean; wordsHeard?: boolean; reread?: boolean; withheld?: boolean; endedAt?: string; prevEndedAt?: string; record?: ReadMarkRecord | null; trace?: string; outrun?: boolean; earlierUnread?: boolean; replyRow?: LateReplyRow; his?: HisRows | null }): Promise<ReplyTurn | undefined> {
  const words = turnEndWords(given);
  const { task, sessionId } = words;
  if (!task || !sessionId) return Promise.resolve(undefined);
  // The same end heard again, known by its identity (turn-end-late.ts): its lines and parts are read once.
  const input = !words.settledOnly && heardAgain(sessionId, { words: words.reply ?? '', ...(given.replyIds ? { ids: given.replyIds } : {}), ...(given.turnGen !== undefined ? { gen: given.turnGen } : {}), endedMs: Date.parse(given.endedAt ?? '') || Date.now() }, task.id) ? turnEndWords({ ...words, wordsHeard: true }) : words;
  // A turn end with words is read as its end saw it, for any task that keeps Threads (the answered check reads it).
  const notes = !input.settledOnly;
  if (!keepsThreads(task)) {
    if (notes) noteLinesNotRead(task.id, sessionId, input, 'the task keeps no Threads');
    return Promise.resolve(undefined);
  }
  const cards = notes || holdsCards(sessionId);
  // One row per turn end no result announced that is read with its words (a follow-up turn, a snapshot's settle).
  if (input.settledBy && !input.settledOnly) log.task.info('reply card lines: a turn end with no result read with its words', { taskId: task.id, sessionId, settledBy: input.settledBy, chars: input.reply?.length ?? 0 });
  // An end with background work still open is a turn of its own for what its lines join (turn-ends.ts); read again, it is the end it was, and a later one stands.
  const heardAt = input.endedAt ?? new Date().toISOString(), id = given.replyIds?.at(-1);
  const end = input.settledOnly ? { at: heardAt } : noteEndRead(sessionId, { at: heardAt, ...(id ? { id } : {}), ...(input.prevEndedAt ? { prev: input.prevEndedAt } : {}), ...(input.withheld ? { open: true } : {}), ...(input.reread ? { reread: true } : {}) }, input.record);
  const endedAt = end.at;
  // Every turn end settles the threads Walnut opened for his messages, after its lines, from every message of the turn and the Stop check's lines the write took (`held`), a cut-off or failed one too with no judge (thread-for-now.ts).
  const forNowBase = { taskId: task.id, sessionId, reply: input.settledOnly ? undefined : input.reply, ...(input.settledOnly || !input.replies ? {} : { replies: input.replies }), stopRan: holdsCards(sessionId), judge: !input.settledOnly };
  let noted!: (turn: ReplyTurn | undefined) => void;
  const ended = new Promise<ReplyTurn | undefined>((r) => { noted = r; });
  void queueCardWrite(sessionId, async () => linesLostTold({ taskId: task.id, sessionId, endedAt, cards }, async () => {
    // Where the session's last end read up to, read in the write before this end notes its own: two ends of one turn decide its threads one after the other, never on one read.
    const forNow: ForNowTurn = { ...forNowBase, after: readBefore(sessionId, task.status_report), turn: replyTurnOf(sessionId, Date.parse(endedAt), input.record) };
    const settle = async () => { forNow.turn = await fencedTurn(forNow.turn, task.id, input.trace); await import('./thread-for-now.js').then((m) => m.settleForNow(forNow), () => {}); };
    // Read in the write, after the turn before it noted what it read (readBefore). Other words of a turn an earlier end read (`reread`) read that very turn again: from where it started.
    // Older than an end already written (a reconnect's batch whose newer read finished first): judged here, in the queue.
    const outrun = !input.settledOnly && endOutrun(sessionId, Date.parse(endedAt), input.outrun || end.older);
    const fresh = notes ? replyTurnOf(sessionId, Date.parse(endedAt), input.record) : undefined;
    // An outrun end reads no turn again: the turn read last is a newer end's (turn-end-late.ts).
    const again = fresh && input.reread && !input.settledOnly && !outrun ? turnAgain(sessionId, fresh) : undefined;
    const read = again?.turn ?? fresh;
    if (read && !input.settledOnly && !outrun) noteTurnRead(sessionId, read);
    // The turn by value: with his messages still queued named on it.
    const spans = read ? await fencedTurn(read, task.id, input.trace) : undefined;
    // Which of his messages in that span this turn read, where it may hold more than this turn (turn-read-his.ts).
    const turn = spans && !input.settledOnly ? await turnReadOf(spans, { taskId: task.id, ...(input.trace !== undefined ? { trace: input.trace } : {}), ...(input.record ? { record: input.record } : {}), ...(input.reply ? { words: input.reply } : {}), ...(input.replyIds ? { replyIds: input.replyIds } : {}), ...(input.his !== undefined ? { his: input.his } : {}), ...(outrun ? { outrun: true } : {}) }) : spans;
    if (turn?.read) forNow.turn = { ...forNow.turn, read: turn.read };
    if (outrun) forNow.outrun = true;
    noted(turn);
    try {
      // A send this turn made on its host hands its thread on at that host's drain: the filing waits for it (bounded), asked synchronously, so with none due or running it takes no step more.
      const handOffs = cards && !input.settledOnly ? hostHandOffWait(sessionId) : undefined;
      if (handOffs) await handOffs;
      const wrote = cards ? await applyReplyCards({ task, sessionId, reply: input.settledOnly ? undefined : input.reply, ...(input.settledOnly || !input.replies ? {} : { replies: input.replies }), ...(input.settledOnly || !input.replyIds ? {} : { replyIds: input.replyIds }), ...(input.settledOnly || !input.window ? {} : { window: input.window }), endedAt, ...(input.settledOnly ? { wordless: true } : {}), ...(again?.filedAt ? { again: again.filedAt } : {}), ...(turn ? { turn } : {}), ...(input.prevEndedAt ? { prevEndedAt: input.prevEndedAt } : {}), ...(end.since ? { turnSince: end.since } : {}), ...(input.record ? { record: input.record } : {}), ...(input.trace !== undefined ? { trace: input.trace } : {}), ...(outrun ? { outrun: true } : {}), ...(input.earlierUnread && !input.settledOnly ? { earlierUnread: true } : {}), ...(input.replyRow && !input.settledOnly ? { replyRow: input.replyRow } : {}), forNow }) : undefined; if (wrote?.held?.length) forNow.held = wrote.held;
    } finally {
      if (!input.settledOnly) noteEndWritten(sessionId, Date.parse(endedAt));
      // Settled at every end, an outrun one for the messages it read alone (ForNowTurn.outrun): a withheld end too (a helper still runs), whose reply placed his thread or whose mark would outlive it,
      // since a session with helpers may end every turn so (2026-12-09). Every way an end skips this: tests/core/org/for-now-settle-guard.test.ts.
      await settle();
    }
  })).finally(() => noted(undefined));
  return ended;
}

/**
 * What the agent is told at its turn's end of his messages that turn read and that still wait where its line said done with no words
 * (unnamed-answer.ts bareDoneWaits). A line that said wip or snoozed, one with seen="yes", and a thread an emoji of the turn is on are
 * told nothing: the work goes on there, or the agent said what his words were. Only the agent knows whether they ask anything.
 */
async function bareDone(taskId: string, cards: readonly CardTag[], reacts: readonly CardReact[], his: (t: OrgThread) => string[]): Promise<SaidRefusal[]> {
  if (!cards.some((c) => c.state === 'done' || c.state === 'answered') || reacts.some((r) => !r.thread)) return [];
  const file = await (await import('./threads-store.js')).readThreads(taskId), onReact = new Set(reacts.map((r) => threadIdNow(file, r.thread!)));
  const { bareDoneWaits, waitsSaid } = await import('./unnamed-answer.js');
  // Words of a line are what stands above it (`part`, '' for none); a line read without them says nothing here.
  const worded = (id: string): boolean => cards.some((c) => threadIdNow(file, c.thread) === id && c.part !== '');
  return [...new Map(cards.filter((c) => !c.merge).map((c) => [threadIdNow(file, c.thread), c])).entries()].flatMap(([id, c]) => {
    const t = file.threads.find((x) => x.id === id);
    if (!t || (c.state !== 'done' && c.state !== 'answered') || c.seen || worded(id) || onReact.has(id)) return [];
    const which = bareDoneWaits(t as never, his(t));
    return which.length ? [waitsSaid(id, { which, how: 'bare' })] : [];
  });
}
