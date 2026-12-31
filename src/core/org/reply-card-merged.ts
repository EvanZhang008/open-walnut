/**
 * The lines that follow a thread merged now to its target, after a turn's merge lines are written
 * (reply-card.ts writeCards). Moved out of reply-card.ts to keep it under 500 lines.
 *
 * Only the line that carries the answer moves: a plain state line (working, update, waiting,
 * answered: its state, latest, words and said place). A close line (done) and a decision line
 * (needs) keep their own id, so they are refused as gone and told, never written on the target (a
 * close of the merged thread never closes the target). A line of a thread not merged now keeps its
 * own id too (review 2026-12-10 r1, M1 and m4). The words of a line that stays behind (a merge line, a close or
 * decision line of the merged thread) still answer his message, now on the target: they go there as a line with no
 * state, so a worded reply files its answer once on the thread his message is on after the merges, whatever lines
 * it carries (guard: tests/e2e/reply-answer-once-guard.test.ts). Which line is kept is decided here; the words each
 * holds come from the one join (turn-words.ts cardsWithWords).
 */
import type { CardTag } from '../../lib/card-tag.js';
import type { Task } from '../types.js';
import type { ReplyTurn } from './thread-question.js';
import { takesTurnWords } from '../../lib/card-turn.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { threadIdNow, type ThreadsFile } from './threads-model.js';
import { mergeLineRefused, mergeLineRefusal } from './thread-agent-files-switch.js';
import { lineSlot, mergeDoneAlready } from './reply-card-decision.js';
import { cardsWithWords, joined, linesInOrder, mergeWordsLand, turnLines, unridden, withGivenWords, type TurnLine } from './turn-words.js';
import { plainStateLine } from '../../lib/card-merge-line.js';
import { namedLinesNow, namedRequestWhy, titlesRequest } from './reply-card-named.js';

/** The line has words of its own: the reply's part, or its summary (the card a separate summary). Pure. */
export const worded = (c: CardTag): boolean => !!replyPartText(c.part) || !!c.summary?.trim();

/**
 * The line as written on `target`. What it says of its own thread stays behind (CardTag): its subject
 * (`title`: the target keeps its own; a Request's title too, told by afterMerges), where it hangs (`under`), why it stood apart (`apart`), his
 * reaction to its own earlier answer (`seen`) and his quoted words (`words`: a close's or merge's ask).
 * What it says of the work moves: state, update, summary, latest, part, turnTotal and the said place
 * (continues, replaces: request numbers are the node's own, the same after a merge). Pure.
 */
export function onTarget(c: CardTag, target: string): CardTag {
  const { title: _title, request: _request, requestTitle: _requestTitle, requestAbout: _requestAbout, under: _under, apart: _apart, seen: _seen, words: _words, latest: _latest, ...work } = c;
  // The target's TL;DR is its own, as through a merged id (reply-card-named.ts namedLatestWhy).
  return { ...work, thread: target };
}

/**
 * `into` (the line kept on the target) with what a moved line says of his message and of the place of its words: the
 * kept line's own word first. Its summary only when the kept line has no words. The reply words come from the one join. Pure.
 */
function withSaidOf(into: CardTag, from: CardTag): CardTag {
  const { summary, continues, replaces, same, follows, asks } = from;
  const said = { ...(continues ? { continues } : {}), ...(replaces ? { replaces } : {}), ...(same ? { same } : {}), ...(follows ? { follows } : {}), ...(asks ? { asks } : {}) };
  return { ...said, ...(summary !== undefined && !worded(into) ? { summary } : {}), ...into };
}

/**
 * The lines after the turn's merges: the plain state line of a thread in `merged` (merged now) named
 * as the target (`after`: the threads once merged), through onTarget. Where it meets a line for the
 * target (the turn's own for it, else one moved there first), that line is kept, with its state and
 * latest, and what the moved one says of his message and its words' place where it says none (withSaidOf).
 * Every other line is kept as given, in the order given. Then each kept line holds every piece of the turn's
 * words that lands on its thread (turn-words.ts cardsWithWords), a merge line's and a left-behind close or
 * decision line's too. `lines`: the turn's lines by message (turnLines, read before the merges); without
 * them, `cards` in the order given. `untitled`: the moved lines that titled a Request, which is written on none. `dropped`: what no line takes (words meeting a close on his words, a
 * summary with no words of the reply), told once by the caller. Pure.
 */
export function linesAfterMerges(after: ThreadsFile, cards: readonly CardTag[], merged: ReadonlySet<string>, lines: readonly TurnLine[] = linesInOrder(cards), endedAt?: string): { cards: CardTag[]; dropped: Array<{ thread: string; under: string }>; untitled?: CardTag[] } {
  const target = (c: CardTag): string | undefined => {
    if (!plainStateLine(c) || !merged.has(c.thread)) return undefined;
    const to = threadIdNow(after, c.thread);
    return to !== c.thread ? to : undefined;
  };
  const out: Array<CardTag | null> = cards.map((c) => (target(c) ? null : c));
  // The line kept for each thread, by its index in `out`: a merge line never counts (lineSlot).
  const kept = new Map<string, number>();
  out.forEach((c, i) => { if (c && !c.merge && !kept.has(c.thread)) kept.set(c.thread, i); });
  const dropped: Array<{ thread: string; under: string }> = [];
  const untitled: CardTag[] = [];
  cards.forEach((c, i) => {
    const to = target(c);
    if (!to) return;
    const moved = onTarget(c, to);
    if (titlesRequest(c)) untitled.push({ ...c, named: c.thread, thread: to });
    const k = kept.get(to);
    if (k === undefined) { out[i] = moved; kept.set(to, i); return; }
    const into = out[k]!;
    if (!worded(moved)) return;
    if (replyPartText(moved.part) ? takesTurnWords(into) : plainStateLine(into) && !worded(into)) out[k] = withSaidOf(into, moved);
    else if (!replyPartText(moved.part)) dropped.push({ thread: c.thread, under: to });
  });
  const said = cardsWithWords(after, out.filter((c): c is CardTag => !!c), lines, merged, endedAt);
  return { cards: said.cards, dropped: [...dropped, ...said.dropped], ...(untitled.length ? { untitled } : {}) };
}

/**
 * The turn's lines (`given`, one per thread) before its merges are written, each with the turn's words for its thread
 * (`reads`, its messages oldest first; turn-words.ts), the words of a merge line done before the turn's end joined in
 * where his message is now (review answer-once r1, B M1: the session merged it itself this turn, or an earlier turn did).
 * A decision such a line carried is the target's own decision line now.
 *
 * A card line's merge= with no words of his merges nothing (mergeLineRefused); merges are calls. Its words go on its own
 * thread, which stays, as that thread's answer, and the session is told once where they went (QA 2026-12-18: a node merged
 * two threads by a line, unasked, and his next message there went unanswered; review 6dc082bae6 r1: the refusal alone filed
 * the turn's answer nowhere). A decision the line carried (`rides`) is its own thread's too: his message stays there, so
 * he is asked there, never on the target he did not write in. Pure but for `refuse`.
 */
export function turnWordsNow(file: ThreadsFile, given: readonly CardTag[], reads: ReadonlyArray<{ cards: readonly CardTag[] }>, refuse: (...rs: LineRefusal[]) => void, endedAt?: string): CardTag[] {
  const lines = withGivenWords(file, turnLines(file, reads), given, reads.length);
  const off = given.filter(mergeLineRefused);
  const refused = new Map(off.map((c) => [c.thread, c.merge]));
  const cards = given.flatMap((c) => {
    if (mergeLineRefused(c)) return [];
    // A merge line holds the words of every message that wrote it, for what its refusal tells (writeMerges).
    if (c.merge) { const own = lines.filter((l) => lineSlot(l.c) === lineSlot(c) && replyPartText(l.c.part)).map((l) => ({ ...l, to: c.thread, text: replyPartText(l.c.part) })); return [own.length > 1 ? { ...c, ...joined(own) } : c]; }
    if (c.rides && mergeDoneAlready(file, { thread: c.rides, merge: c.thread })) return [unridden(c, c.thread)];
    return [c.rides && refused.get(c.rides) === c.thread ? unridden(c, c.rides) : c];
  });
  const now = cardsWithWords(file, cards, lines, undefined, endedAt);
  refuse(...now.dropped.filter((d) => !refused.has(d.thread)).map(droppedOnMerge));
  for (const c of off) {
    const words = lines.some((l) => l.c.thread === c.thread && !l.c.state && replyPartText(l.c.part));
    const filed = !words ? '' : now.dropped.some((d) => d.thread === c.thread) ? `; its words were filed on no card: give them on a line of ${c.thread}` : `; its words were filed as ${c.thread}'s answer`;
    const latest = c.latest ? `; its latest= was not written: give ${c.thread} a line with its state for it` : '';
    refuse(refusal.merge(c, new Error(mergeLineRefusal(c.thread, c.merge!) + filed + latest), undefined, !!(filed || latest)));
  }
  return now.cards;
}

/** What a moved line that lost its words to the target's own line is told (review 2026-12-10 r1, M3). */
export const droppedOnMerge = (d: { thread: string; under: string }): LineRefusal => ({
  ...refusal.unread(`${d.thread} was merged into ${d.under} this turn, and another line of the reply gives ${d.under} its own words, so the words on the ${d.thread} line were not filed`, d.thread), more: true });

/**
 * The turn's lines once its merges are written (reply-card.ts writeCards): `cards`, the lines to write,
 * and `all`, every line of the turn (said places and part answers read them), each through
 * linesAfterMerges for the threads `merged` now (`after`: the threads as they are then, read only when a thread
 * merged or a merge line was refused). A moved line that lost its words goes to `refuse`, once. `lines`: the turn's
 * lines by message (turnLines, read before the merges). Words cut to what a card holds are told here for a line no
 * state write tells (reply-card.ts cardLines tells its own): a decision's, and an answer's with no state.
 */
export async function afterMerges(taskId: string, given: readonly CardTag[], every: readonly CardTag[], merged: ReadonlySet<string>, refuse: (...rs: LineRefusal[]) => void, lines?: readonly TurnLine[], unridden: ReadonlySet<string> = new Set(), endedAt?: string): Promise<{ cards: CardTag[]; all: CardTag[] }> {
  // A decision a merge line carried whose merge did not go through here (writeMerges `unridden`) is not written.
  const [rode, all] = [given, every].map((cs) => cs.filter((c) => !c.rides || !unridden.has(c.rides)));
  // A line through a merged id writes no title, and one kept apart nothing; its words still file from `all` (reply-card-named.ts).
  const cards = namedLinesNow(rode!, refuse);
  const told = (now: { cards: CardTag[]; all: CardTag[] }) => {
    refuse(...now.all.filter((c) => c.turnTotal && !c.merge && (!c.state || c.state === 'needs')).map((c) => refusal.cut(c.thread, c.turnTotal!, REPLY_PART_MAX, c.thread, 'turn')));
    return now;
  };
  if (!merged.size && !cards.some((c) => c.merge)) return told({ cards: [...cards], all: [...all!] });
  const after = await (await import('./threads-store.js')).readThreads(taskId);
  const now = linesAfterMerges(after, cards, merged, lines, endedAt);
  refuse(...now.dropped.filter((d) => merged.has(d.thread)).map(droppedOnMerge), ...(now.untitled ?? []).map((c) => refusal.unread(namedRequestWhy(c), c.thread)));
  return told({ cards: now.cards, all: linesAfterMerges(after, all!, merged, lines, endedAt).cards });
}

/**
 * The turn's merge lines, written before its other lines (reply-card.ts writeCards), each through
 * merge_into's own write (thread-tree-merge.ts, else threads-store.ts mergeThread) with the turn that
 * answers him; before them (threads_followup_joins) each line's under= that is the merge of the
 * thread his message opened this turn (thread-followup-joins.ts joinLines). A thread merged goes into
 * `applied` and `closing`, a refused merge to `refuse`. Returns the threads joined by their under=,
 * whose under= is then not written. Moved out of reply-card.ts to keep it under 500 lines.
 * A decision the merge line carried (CardTag `rides`, lib/card-merge-line.ts) is one unit with it: when the merge is
 * refused, its thread goes into `unridden` (the decision is not written) and the refusal says so (QA r23 review r1,
 * B 3, A L2); when it goes to another node, the decision is written there, on the thread it merged into.
 */
export async function writeMerges(x: { task: Task; sessionId: string; cards: readonly CardTag[]; turn: ReplyTurn; applied: string[]; closing: Set<string>; refuse: (...rs: LineRefusal[]) => void; unridden?: Set<string> }): Promise<ReadonlySet<string>> {
  const { task } = x;
  const by = `task:${task.id}` as const;
  const merged = (id: string): void => { x.applied.push(id); x.closing.add(id); };
  const joined = await (await import('./thread-followup-joins.js')).joinLines(task.id, x.cards, x.turn, x.sessionId, merged);
  for (const m of x.cards.filter((y) => y.merge)) {
    const rider = x.cards.find((d) => d.rides === m.thread && d.thread === m.merge);
    // The words a told merge reports: its own and its decision's when one rode it; the decision is no line of the target to land on.
    const c = rider ? { ...m, part: [...new Set([m.part, rider.part].filter((p) => replyPartText(p)))].join('\n\n') } : m;
    const lines = rider ? x.cards.filter((y) => y !== rider) : x.cards;
    try {
      const [{ mergeAcrossNodes }, store] = await Promise.all([import('./thread-tree-merge.js'), import('./threads-store.js')]);
      // `words`: he asked to combine them (thread_update's merge_into with user_words). This reply
      // answers his question on the thread it merges (thread-question.ts mergedState).
      const opts = { replyTurn: x.turn, ...(c.words ? { userWords: c.words } : {}) };
      const across = await mergeAcrossNodes({ from: task, threadId: c.thread, intoId: c.merge!, by, asker: task.id, opts });
      // On another node: the words land where the thread lives now (mergeWordsLand), and a decision it carried is
      // written there as that node's own decision line (card-line-below.ts linesForBelow), not here.
      if (across) {
        if (rider) { x.unridden?.add(c.thread); await (await import('./card-line-below.js')).linesForBelow(task, x.sessionId, [(({ rides: _r, ...d }) => d as CardTag)(rider)], x.refuse); }
      } else await store.mergeThread(task.id, c.thread, c.merge!, by, opts);
      merged(c.thread);
    } catch (err) {
      // Refused: its words go on the target's own line of the turn (linesAfterMerges), else nowhere, and the refusal says
      // where (mergeWordsLand). Its thread went to another node before this turn: its words land where it lives there.
      const file = await (await import('./threads-store.js')).readThreads(task.id);
      const land = mergeWordsLand(file, c, lines);
      if (rider) x.unridden?.add(c.thread);
      const why = rider ? new Error(`${err instanceof Error ? err.message : String(err)}; the decision on ${c.merge} its line carried was not put to him either`) : err;
      x.refuse(refusal.merge(c, why, land && 'to' in land ? { on: land.to } : land?.told === 'nowhere' ? 'nowhere' : undefined, !!rider));
    }
  }
  return joined;
}
