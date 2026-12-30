/**
 * A reply's card lines, written to the threads they name
 * (lib/card-tag.ts reads the lines; 2026-11-25, the user, translated: "in what
 * it returns, it adds this tag. Then it is both its reply to me and its reply to the thread").
 *
 * When a node's turn ends, Walnut reads the lines off the turn's own last words (reply-card-turn.ts
 * starts the write in the step that arms the status question, which waits for it) and applies each
 * line through the code that already owns the write, never a second copy of its rules:
 *  - working, waiting, answered, done: exactly a line of the status question (sessions/
 *    status-threads.ts applyThreadLines: planThreadWrites, patchForLine, lineMay and the rest), with
 *    its title and its "he reacted" mark under the same conditions the question's lines have;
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
 * A line is written from what the reply saw: a message of his the session has not answered when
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
import { unpairedOf } from './turn-unpaired.js';
import { cutEnd } from '../text-cut.js';
import type { Task } from '../types.js'; import { applyCloseCard, applyNeedsCard, asksStanding, cardsNow, cardsNowRead, closesNow, droppedWhy, lineSlot, needsKey, notOpenReason, passedOverBy, unclosed, upAlready, turnLinesNow } from './reply-card-decision.js';
import type { StatusReport } from '../user-status.js';
import {
  applyThreadLines, wroteSinceAnswer,
  type StatusThreadLine, type ThreadLineState, type ThreadMark,
} from '../sessions/status-threads.js';
import { noteLineAsks } from '../sessions/status-thread-asked.js';
import { linesLostTold, readRefusals, refusal, lineAnswers, resetToldRefusals, tellRefusals, unwrittenRefusals, type CardRefusal, type LineRefusal } from './reply-card-told.js';
import { unwrittenOf, type LineOutcome, type LineUnwritten } from '../sessions/status-thread-line.js';
import { noteCarded, queueCardWrite } from '../sessions/status-thread-carded.js';
import { cardStreamNow } from './card-stream-switch.js';
import { newsAtWork, saidOfLines, withAnswered, withStored } from './reply-said.js';
import type { SaidRefusal } from './thread-requests-said.js'; import { oneQuestions } from './ask-words.js'; import { namesNoQuestion } from '../../lib/card-question.js'; import { dropAnswered } from './unnamed-answer.js'; import { idsLeft } from './request-by-id.js';
import { cardReadNow } from './card-read-now.js';
import { earlierLines } from './reply-card-earlier.js';
import { linesOff, noteLinesNotRead } from './reply-card-unread.js';
import { noteTurnCardsRead } from './turn-cards-read.js';
import { hisInTurn, partWords, replyPartText, REPLY_PART_MAX, turnMessages, type PartWords } from './reply-part.js';
import { handedThisTurn } from './thread-handed-on.js';
import { noteLinesSpoken } from './lines-spoken.js';
import { writtenAsOne } from './thread-filings.js';
import { linesAnswering, writeAnswers } from './reply-card-answers.js';
import { sawMessage, seenUpTo, type ReplySaw } from './reply-card-saw.js';
import { reactsOnly, turnLeftAt } from './message-reactions.js';
import { keepsThreads } from './keeps-threads.js';
import { closedByHim, opensForNews } from './thread-closed-by.js';
import { threadTitleOf } from './request-titles.js';
import { goesOnAsks, readByHisWords } from './thread-goes-on.js';
import { THREAD_REPLY_MAX, THREAD_TITLE_MAX, threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';
import { underAlready, underHisClose } from './thread-under.js';
import { opAskedThisTurn, opSummaryAsLatest, opWroteThisTurn, writeStaysUp, type StaysUp, resetLineWrote, saysWhatStands, turnBound, type TurnBound } from './reply-card-op.js';
import type { ReplyTurn } from './thread-question.js';
import { beforeOwnReply, type TurnOwn } from './thread-answer-write.js';
import type { ForNowTurn } from './thread-for-now.js';
import { fenceTurn, fencedTurn, notRead, queuedLines } from './reply-queued.js';
import { keepReadMark, noteRead, noteTurnRead, readBefore, replyTurnOf, resetReadMarks, turnAgain, type ReadMarkRecord } from './reply-turn-read.js';
import { turnThreadsOn, writtenByTurn } from './turn-wrote.js'; import { givenBy, noteLinesTold } from './lines-told.js';
import { noteEndRead } from '../sessions/turn-ends.js';
import { turnReadOf, type HisRows } from './turn-read-his.js';
import { endCardWrite } from './reply-card-end.js';
import { endReplyRow, lateRowFor, type LateReplyRow } from './turn-lines-durable.js';
import { endOutrun, heardAgain, noteEndWritten, olderEndLines, resetTurnEndsHeard, turnEndWords, writtenSince } from './turn-end-late.js';
export { turnEndWords } from './turn-end-late.js';

export type { CardRefusal } from './reply-card-told.js';
export { opWroteThisTurn } from './reply-card-op.js';
export { holdCards, noteStopCheck } from './reply-card-held.js';
export { readBefore, replyTurnOf, type ReadMarkRecord } from './reply-turn-read.js';
export { seenUpTo, type ReplySaw } from './reply-card-saw.js';
const cut = (s: string, max: number) => s.slice(0, cutEnd(s, max));

type LineFields = Pick<StatusReport, 'threads' | 'thread_titles' | 'threads_seen'>;

/**
 * The state lines as the status question's own fields, each with what the reply saw of its thread.
 * A title goes on only where a line of the question may give one (an untitled thread, or a title
 * that still asks him what waits on him no more), a reaction only where he wrote since an answer:
 * planThreadWrites holds both. A thread that waits on him, like one the question lists with "no line
 * for it", gets none. `op`: the session and its last turn's end (reply-card-op.ts); `opWon`: the
 * threads whose line said what the turn's own thread_update left standing. A line that says another
 * state or summary there is not written either, and is refused (`yielded`), so the session hears
 * that its thread_update stands (review 2026-11-30: a result given only in the line sat on no card).
 * `newer`: the threads written after an end a newer one outran (turn-end-late.ts): refused (`newer`). Pure.
 */
export function cardLines(file: ThreadsFile, cards: readonly CardTag[], saw: ReplySaw, op?: TurnBound, turn?: ReplyTurn, newer?: ReadonlySet<string>): { fields: LineFields; spoke: Array<{ id: string; upTo: string }>; refused: LineRefusal[]; opWon: string[]; stays: StaysUp[]; unwritten: LineUnwritten[]; noneOfHis: string[] } {
  const threads: StatusThreadLine[] = [];
  const titles: ThreadMark[] = [];
  const seen: ThreadMark[] = [];
  const spoke: Array<{ id: string; upTo: string }> = [];
  const refused: LineRefusal[] = [];
  const opWon: string[] = [];
  const unwritten: LineUnwritten[] = [];
  const stays: StaysUp[] = [];
  const noneOfHis: string[] = []; // the threads whose line's turn answered no message of his there (reply-said.ts answeredNone)
  let hisAt = '';
  for (const t of file.threads) for (const m of t.messages) if (sawMessage(t, m, saw) && m.at > hisAt) hisAt = m.at;
  for (const c of cards) {
    // A close on his words is the store's own write (applyCloseCard), never a state line.
    if (!c.state || c.state === 'needs' || c.merge || closesNow(c)) continue;
    const why = notOpenReason(file, c.thread);
    const t = file.threads.find((x) => x.id === c.thread);
    // A thread he closed himself is told once, not every turn the line comes again (thread-closed-by.ts closedByHim).
    if (why || !t) { refused.push(refusal.gone(c, why ?? c.thread, !!t?.closed && !t.movedTo, !!t && closedByHim(t))); continue; }
    if (newer?.has(t.id)) { refused.push(refusal.newer(t.id)); continue; }
    // One Walnut or an agent closed (notOpenReason) is read as open: its line reopens it when it brings news (status-thread-line.ts lineOutcome).
    // A thread waiting on his decision takes a line too (2026-12-21: the node moves its card as it sees fit).
    const shut = opensForNews(t);
    const upTo = seenUpTo(t, saw);
    const mark = { id: t.id, upTo, hisAt };
    // The reply's part is the description, the summary or latest its latest line (reply-part.ts).
    const his = hisInTurn(t, turn, (m) => sawMessage(t, m, saw));
    if (!his) noneOfHis.push(t.id);
    // Such a one opens again only for words (status-thread-line.ts lineOutcome). A working or
    // waiting line whose part only says the work waits (bareHold) never opens it nor replaces the answer he
    // read: its words are the card's latest line, as on an open card, never stored nowhere (review r1 of 2026-12-11).
    const read = partWords(c, his, THREAD_REPLY_MAX);
    const hold = shut && !read.part && !read.progress && !read.latest ? replyPartText(c.part) : '';
    const words = hold ? { ...read, latest: hold } : read;
    // Words above a working or waiting line in the turn that handed his request on are the hand-off's row
    // under his message (reply-part-answers.ts), never the card's description, whatever their length:
    // the line writes its state and the latest line (thread-handed-on.ts handedThisTurn).
    const handedNow = !!words.part && (c.state === 'working' || c.state === 'waiting') && handedThisTurn(turnMessages(t, turn, (m) => sawMessage(t, m, saw)), turn) !== undefined;
    const part: PartWords = handedNow ? { latest: words.latest ?? replyPartText(c.part)! } : words;
    const progress = part.progress ?? '';
    // A summary over the store's cap is told what it lost.
    if (part.cut) refused.push(refusal.cut(t.id, part.cut, part.part ? REPLY_PART_MAX : THREAD_REPLY_MAX, t.id, part.part ? 'part' : 'summary'));
    // The turn's words for it joined across its messages were over the cap: the newest whole, the oldest cut (turn-words.ts joined).
    else if (part.part && c.turnTotal) refused.push(refusal.cut(t.id, c.turnTotal, REPLY_PART_MAX, t.id, 'turn'));
    // Its summary is the op's of this turn: the line takes no state and no words, and still speaks for it.
    // A line with the reply's part (review round 2, S5): the chat's words are the
    // description, and the op's summary is kept as the short line (latest), never a second description.
    const opWrote = opWroteThisTurn(t, op);
    const opLatest = opWrote && part.part ? opSummaryAsLatest(t) : undefined;
    // The decision this turn's op asked stays up: the line writes its latest alone.
    if (opAskedThisTurn(t, op)) { stays.push({ thread: t.id, ...(c.latest ? { latest: c.latest } : {}) }); refused.push(refusal.stands(t.id)); }
    else if (opWrote && !part.part) {
      if (saysWhatStands(t, c.state!, progress)) opWon.push(t.id);
      else refused.push(refusal.yielded(c, !op?.since));
    } else {
      // The line's own latest wins; the op's first sentence stands in only when the line gives none (review round 3, S5).
      const latest = part.latest ?? opLatest;
      const state = (c.aside ? 'waiting' : c.state) as ThreadLineState;
      threads.push({ ...mark, title: t.title, state, ...(progress ? { progress } : {}), ...(part.part ? { part: true as const } : {}), ...(progress && newsAtWork(c) ? { update: true as const } : {}), ...(latest ? { latest } : {}) });
    }
    // A line's title is written whenever it says another one (2026-12-21: no subject is kept from a rename).
    // A Request's title names an untitled thread too, and no other (request-titles.ts).
    const title = threadTitleOf(c, t);
    if (title && (title.trim() !== t.title.trim() || !t.titled)) titles.push({ ...mark, title: cut(title, THREAD_TITLE_MAX) });
    if (c.seen && wroteSinceAnswer(file, t)) seen.push(mark);
    spoke.push({ id: t.id, upTo });
  }
  return { fields: { ...(threads.length ? { threads } : {}), ...(titles.length ? { thread_titles: titles } : {}), ...(seen.length ? { threads_seen: seen } : {}) }, spoke, refused, opWon, unwritten, noneOfHis, stays };
}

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
export async function applyReplyCards(input: { task: Task; sessionId: string; reply: string | undefined; replies?: readonly string[]; replyIds?: readonly string[]; now?: number; endedAt?: string; wordless?: boolean; again?: string; turn?: ReplyTurn; prevEndedAt?: string; /** When the end read before this one was, with work still open or not (turn-ends.ts noteEndRead); none given: `prevEndedAt`. */ turnSince?: string; record?: ReadMarkRecord | null; trace?: string; outrun?: boolean; earlierUnread?: boolean; replyRow?: LateReplyRow; forNow?: ForNowTurn }): Promise<{ applied: string[]; refused: CardRefusal[]; notes: CardRefusal[]; opened: Array<{ from: string; thread: string }>; held?: CardTag[] }> {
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
    let reads = readTurnBlocks(turnReplyTexts(input), cardReadNow()).reads;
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
    const last = new Set(said.map(lineSlot));
    const earlier = earlierLines(nowFile, blocks).filter((c) => !last.has(lineSlot(c)));
    if (earlier.length) log.task.info('reply card lines: read from every message of the turn', { taskId: task.id, sessionId, messages: blocks.length + 1, threads: earlier.map((c) => c.thread) });
    const spoken = new Set([...last, ...earlier.map(lineSlot)]);
    cards = [...cardsNow(nowFile, mine.cards).filter((c) => !spoken.has(lineSlot(c))), ...earlier, ...said]; // across messages a merge keeps its own slot (lineSlot; carrier rule F2): slotsAmong holds within one message only
    // Each line has the turn's words for its thread, every message's and those of a merge done already (reply-card-merged.ts turnWordsNow); a merge= he did not ask for files its words on its own thread.
    if (!input.wordless && input.replies?.length) ({ cards, reads } = (await import('./reply-card-earlier.js')).withMergeWords(cards, reads, input.replies, nowFile));
    // His chat messages they answer count as on their card already, so each answer goes to its own question: one of an earlier turn is put there now (thread-chat-back.ts), this turn's join below.
    const placesHis = !input.outrun || !!input.turn?.read; // an outrun end places the messages it read itself, where they are named (turn-read-his.ts)
    const his = input.forNow && !input.wordless && placesHis ? await (await import('./thread-chat-back.js')).chatAsFiled(task.id, sessionId, nowFile, [{ cards: mine.cards }, ...reads], input.turn) : { file: nowFile, asFiled: nowFile }; nowFile = his.file;
    cards = (await import('./reply-card-merged.js')).turnWordsNow(his.asFiled, cards, reads, refuse, input.endedAt);
    // A card with no words of its own takes the words the turn gave its thread, from the turn's messages its end hook carries (reply-card-earlier.ts).
    if (!input.wordless && input.replies?.length) cards = (await import('./reply-card-earlier.js')).withEarlierParts(cards, input.replies, nowFile); cards = await (await import('./card-line-below.js')).linesForBelow(task, sessionId, cards, refuse, { ...(input.endedAt ? { at: input.endedAt } : {}), ...(input.outrun ? { outrun: true } : {}), ...(input.trace !== undefined ? { trace: input.trace } : {}), op: turnBound(sessionId, input.turnSince ?? input.prevEndedAt) }); // threads_explicit_open: a line for a thread below is written there
    // A decision line that could not be read is named by every status question too, until a line for it is written (status-thread-asked.ts).
    if (read.unread.length) (await import('./reply-card-stop.js')).noteUnreadDecisions(task.id, nowFile, read.unread, new Set(cards.map((c) => c.thread)));
    // What this turn's end saw of his messages: its lines are written from it, and the next turn's check owes none for them.
    const saw: ReplySaw = { queued: await queuedLines(sessionId, input.trace !== undefined ? { trace: input.trace } : {}), ...(input.endedAt ? { endedAt: input.endedAt } : {}) };
    // What this reply answers, read before its own reading is noted (a merge line of his question).
    // His messages still queued are named on it, so no merge of this reply reads them answered (reply-queued.ts fenceTurn).
    const turn = fenceTurn(input.turn ?? replyTurnOf(sessionId, input.endedAt ? Date.parse(input.endedAt) : input.now ?? Date.now(), input.record), nowFile, saw.queued);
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
    const asRead = (await import('./request-place.js')).requestLines(nowFile, [...cards, ...reads.flatMap((r) => r.cards)], (t) => turnMessages(t, turn, (m) => sawMessage(t, m, saw))); cards = cards.map(asRead); reads = reads.map((r) => ({ ...r, cards: r.cards.map(asRead) }));
    if (!input.wordless) {
      const moved = noteRead(sessionId, await store.readThreads(task.id), (t, m) => sawMessage(t, m, saw));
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
    if (cards.length) await writtenByTurn({ sid: sessionId, at: endAt, row, queued: saw.queued }, () => writeCards({ ...(joinHis ? { joinHis } : {}), task, sessionId, cards, mine, saw, turn, refuse, refused: () => [...refused], out: wrote, unwritten, lines, own, bound: turnBound(sessionId, input.turnSince ?? input.prevEndedAt), ...(input.again !== undefined ? { again: input.again } : {}), ...(input.prevEndedAt ? { prevEndedAt: input.prevEndedAt } : {}), ...(newer ? { newer } : {}) }));
    const reacts = input.wordless || input.outrun ? [] : reads.flatMap((r) => r.reacts ?? []); // the emoji its lines put on his messages, after the words: they never stand for an answer (message-reactions.ts)
    if (reacts.length) wrote.applied.push(...await (await import('./message-reactions.js')).writeReactions(task.id, { reacts, turn, saw: (t, m) => sawMessage(t, m, saw), at: endAt, by: `task:${task.id}`, alone: turnLeftAt(sessionId, Date.parse(endAt))?.only ?? reactsOnly(input.reply) }));
    if (!cards.length && !input.wordless && !input.outrun) noteCarded(task.id, []);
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
async function writeCards(x: { joinHis?: (file: ThreadsFile, decided?: boolean, opens?: ReadonlySet<string>) => Promise<ThreadsFile>; cards: CardTag[]; mine: { asked: ReadonlySet<string>; said: readonly SaidRefusal[]; early: ReadonlyMap<string, string> }; saw: ReplySaw; turn: ReplyTurn; refuse: (...rs: LineRefusal[]) => void; refused: () => readonly LineRefusal[]; out: CardsWritten; unwritten: LineUnwritten[]; lines: readonly import('./turn-words.js').TurnLine[]; own: TurnOwn; task: Task; sessionId: string; bound: TurnBound; again?: string; prevEndedAt?: string; newer?: ReadonlySet<string> }): Promise<void> {
  const { task, sessionId, mine, refuse } = x, began = new Date().toISOString();
  // An end older than a write a newer turn made on a thread: its lines there are not written, only told; its words are still filed (turn-end-late.ts).
  const older = olderEndLines(x.cards, x.newer);
  refuse(...older.refused);
  const { applied, opened } = x.out;
  // The threads the lines spoke for, and those their merge or close closed (listed all the same, reply-card-end.ts).
  let spoke: Array<{ id: string; upTo: string }> = [], done = false;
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
    const { ownPlaces, writeAlso } = await import('./thread-requests-also.js'), end = x.saw.endedAt ?? began, { unread, unsure } = notRead(x.saw.queued);
    const also = await writeAlso(task.id, all, end, { said: saidOut, changed: applied }, { ...(x.turn?.after ? { readTo: x.turn.after } : {}), unread, unsure, answersHis: (t) => hisInTurn(t, x.turn, (m) => sawMessage(t, m, x.saw)) }); // the turn's answers for other Requests than their line's, and one he wrote after: first, so they stand whatever the line comes to; on a closed card after the line that opens it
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
        continue;
      }
      try {
        const r = await applyNeedsCard(task.id, sessionId, c, bound, saidOut, x.lines.map((l) => l.c));
        if (r.yielded) { refuse(refusal.yielded(c, !bound.since, r.question, r.unheard)); yielded.push(c.thread); continue; }
        applied.push(c.thread); if (r.beside) refuse(refusal.leftUnread(...r.beside));
        if (namesNoQuestion(c) && c.decision !== 'same') refuse(refusal.noAsk(c));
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
    const now = await past(); [cards, all] = [now.decisions(cards), now.decisions(all)]; if (all.some((c) => c.also)) [cards, all] = [ownPlaces(nowFile.threads, cards, end, [], unread), ownPlaces(nowFile.threads, all, end, saidOut, unread)];
    saidLines = saidNow(); // as the lines read now: a close not made says no done
    // seen="yes": his chat message of this turn reads the thread's last answer before it (thread-goes-on.ts), so the line below is read with that answer behind him.
    const goesOn = goesOnAsks(nowFile, cards, x, (t, m) => sawMessage(t, m, x.saw));
    if (goesOn.length) { refuse(...(await readByHisWords(task.id, goesOn, Date.now())).map((r) => refusal.seen(r.thread, r.why))); nowFile = beforeOwnReply(await store.readThreads(task.id), x.own, x.again); }
    const lines = readLines();
    refuse(...lines.refused);
    spoke = lines.spoke; x.unwritten.push(...lines.unwritten);
    if (lines.opWon.length) log.task.info('reply card lines: lines that say what the turn\'s own thread_update wrote', { taskId: task.id, sessionId, threads: lines.opWon });
    // No end of an earlier turn known (a first turn, a restart with no report of its own): the op stood, and this says so.
    yielded.push(...lines.refused.filter((r) => r.kind === 'yielded').map((r) => r.thread ?? ''));
    if (!bound.since && (yielded.length || lines.opWon.length)) log.task.info('reply card lines: no earlier turn end known, the session\'s own thread_update stands', { taskId: task.id, sessionId, threads: [...new Set([...yielded, ...lines.opWon])] });
    const said: { outcomes?: LineOutcome[]; said?: SaidRefusal[] } = { said: saidOut };
    // One write to every reader of the node: a page never sees the lines without the answers. Each line's part is the answer under his messages there that the turn answered (reply-part-answers.ts).
    const elsewhere: (() => Promise<void>)[] = [];
    await writtenAsOne(task.id, async () => {
      const changed = Object.keys(lines.fields).length ? await applyThreadLines(task.id, lines.fields, undefined, 'reply card lines', undefined, undefined, said, undefined, withAnswered(saidLines, (id) => !lines.noneOfHis.includes(id))) : [];
      applied.push(...changed, ...await writeStaysUp(task.id, lines.stays)); await also.opened();
      // Every line whose new words wrote nothing is counted now, before the part answers, so a throw there lists only written lines (told with threads_line_words_current).
      refuse(...unwrittenRefusals(said.outcomes ?? [])); x.unwritten.push(...unwrittenOf(said.outcomes ?? []));
      await (await import('./reply-part-answers.js')).filePartAnswers({ taskId: task.id, sessionId, file: nowFile, cards: now.answering(all), saw: (t, m) => sawMessage(t, m, x.saw) && now.answers(t, m), read: (t, m) => sawMessage(t, m, x.saw), queued: x.saw.queued, turn: x.turn, lines: now.lines, asked: { sid: sessionId, began, since: [began, ...(mine.early?.values() ?? [])].sort()[0]! }, own: x.own, ...(x.again ? { again: x.again } : {}), ...(x.prevEndedAt ? { since: x.prevEndedAt } : {}), ...(saidLines ? { said: saidLines, saidOut } : {}), saidByAsk, overHim: new Set(overHim.keys()), elsewhere: (write) => { elsewhere.push(write); } });
      saidOut.push(...await (await import('./request-words-write.js')).writeRequestWords(task.id, cards, (t, m) => sawMessage(t, m, x.saw), closing, (t) => turnMessages(t, x.turn, (m) => sawMessage(t, m, x.saw)))); // threads_request_response: what a line says of his newest message there
      if (cards.some((c) => c.state === 'waiting' || c.state === 'done' || c.aside)) refuse(...await (await import('./reply-card-until.js')).writeUntil(task.id, cards, new Set(lines.spoke.map((s) => s.id)), nowFile, x.saw.endedAt)); // a snoozed line has a time: its until, the one that runs, or the default; a done one closes no card he put aside
    }); for (const write of elsewhere) await write(); await also.kept(new Set(lines.stays.map((s) => s.thread))); // words on another node's thread: after, never inside (thread-filings.ts)
    if (saidOut.some((x) => x.what === 'answers')) await dropAnswered(saidOut, async () => (await store.readThreads(task.id)).threads as never); // what the line said last can join two questions as one
    refuse(...saidOut.map(refusal.said)); // a place the store refused, the reply filed by the rule
    done = true;
  } finally {
    await endCardWrite({ taskId: task.id, applied, spoke, refused: x.refused(), unwritten: x.unwritten, closing, carded: done && !x.newer });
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
export function turnEndedWith(given: { task: Task | null | undefined; sessionId: string; reply: string | undefined; replies?: readonly string[]; replyIds?: readonly string[]; turnGen?: number; settledBy?: string; settledOnly?: boolean; endedOnError?: boolean; wordsHeard?: boolean; reread?: boolean; withheld?: boolean; endedAt?: string; prevEndedAt?: string; record?: ReadMarkRecord | null; trace?: string; outrun?: boolean; earlierUnread?: boolean; replyRow?: LateReplyRow; his?: HisRows | null }): Promise<ReplyTurn | undefined> {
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
    const fenced = spans && !input.settledOnly ? await turnReadOf(spans, { taskId: task.id, ...(input.trace !== undefined ? { trace: input.trace } : {}), ...(input.record ? { record: input.record } : {}), ...(input.reply ? { words: input.reply } : {}), ...(input.replyIds ? { replyIds: input.replyIds } : {}), ...(input.his !== undefined ? { his: input.his } : {}), ...(outrun ? { outrun: true } : {}) }) : spans;
    // Never in the way of the lines' write: a read that fails hands nothing.
    let unpaired: string | undefined;
    try { unpaired = fenced ? unpairedOf(input) : undefined; } catch { unpaired = undefined; }
    // The write files these words too, under his message no line gave words to (reply-part-answers.ts outsideAnswer).
    const turn = fenced && unpaired !== undefined ? { ...fenced, unpaired } : fenced;
    if (turn?.read) forNow.turn = { ...forNow.turn, read: turn.read };
    if (outrun) forNow.outrun = true;
    noted(turn);
    try {
      // A send this turn made on its host hands its thread on at that host's drain: the filing waits for it (bounded), asked synchronously, so with none due or running it takes no step more.
      const handOffs = cards && !input.settledOnly ? hostHandOffWait(sessionId) : undefined;
      if (handOffs) await handOffs;
      const wrote = cards ? await applyReplyCards({ task, sessionId, reply: input.settledOnly ? undefined : input.reply, ...(input.settledOnly || !input.replies ? {} : { replies: input.replies }), ...(input.settledOnly || !input.replyIds ? {} : { replyIds: input.replyIds }), endedAt, ...(input.settledOnly ? { wordless: true } : {}), ...(again?.filedAt ? { again: again.filedAt } : {}), ...(turn ? { turn } : {}), ...(input.prevEndedAt ? { prevEndedAt: input.prevEndedAt } : {}), ...(end.since ? { turnSince: end.since } : {}), ...(input.record ? { record: input.record } : {}), ...(input.trace !== undefined ? { trace: input.trace } : {}), ...(outrun ? { outrun: true } : {}), ...(input.earlierUnread && !input.settledOnly ? { earlierUnread: true } : {}), ...(input.replyRow && !input.settledOnly ? { replyRow: input.replyRow } : {}), forNow }) : undefined; if (wrote?.held?.length) forNow.held = wrote.held;
    } finally {
      if (!input.settledOnly) noteEndWritten(sessionId, Date.parse(endedAt));
      // Settled at every end, an outrun one for the messages it read alone (ForNowTurn.outrun): a withheld end too (a helper still runs), whose reply placed his thread or whose mark would outlive it,
      // since a session with helpers may end every turn so (2026-12-09). Every way an end skips this: tests/core/org/for-now-settle-guard.test.ts.
      await settle();
    }
  })).finally(() => noted(undefined));
  return ended;
}
