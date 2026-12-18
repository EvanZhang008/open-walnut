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
 * it carries (carrierTarget; guard: tests/e2e/reply-answer-once-guard.test.ts).
 */
import type { CardTag } from '../../lib/card-tag.js';
import type { Task } from '../types.js';
import type { ReplyTurn } from './thread-question.js';
import { joinTurnWords, pieceOf } from '../../lib/card-turn.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { threadIdNow, type ThreadsFile } from './threads-model.js';
import { explicitOpenNow, mergeLineRefused, mergeLineRefusal } from './thread-agent-files-switch.js';
import { lineSlot, mergeDoneAlready } from './reply-card-decision.js';
import { plainStateLine } from '../../lib/card-merge-line.js';

/** The line has words of its own: the reply's part, or its summary (the card a separate summary). Pure. */
export const worded = (c: CardTag): boolean => !!replyPartText(c.part) || !!c.summary?.trim();

/**
 * The line as written on `target`. What it says of its own thread stays behind (CardTag): its subject
 * (`title`: the target keeps its own), where it hangs (`under`), why it stood apart (`apart`), his
 * reaction to its own earlier answer (`seen`) and his quoted words (`words`: a close's or merge's ask).
 * What it says of the work moves: state, update, summary, latest, part, turnTotal and the said place
 * (continues, replaces: request numbers are the node's own, the same after a merge). Pure.
 */
export function onTarget(c: CardTag, target: string): CardTag {
  const { title: _title, under: _under, apart: _apart, seen: _seen, words: _words, latest, ...work } = c;
  // threads_explicit_open: the target's TL;DR is its own, as through a merged id (reply-card-named.ts namedLatestWhy).
  return { ...work, ...(latest && !explicitOpenNow() ? { latest } : {}), thread: target };
}

/** `into` (the line kept on the target) with the words of `from` (a moved line): the target's own state, update and latest stay. Pure. */
function withWordsOf(into: CardTag, from: CardTag): CardTag {
  const { part, turnTotal, summary, continues, replaces, latest, carriedState } = from;
  const { part: _p, turnTotal: _t, summary: _s, continues: _c, replaces: _r, ...own } = into;
  return {
    // The left-behind line's reading goes only onto a kept line that says no state of its own (review r2 F1).
    ...own, ...(carriedState && !own.state ? { carriedState } : {}),
    ...(part !== undefined ? { part } : {}), ...(turnTotal !== undefined ? { turnTotal } : {}), ...(summary !== undefined ? { summary } : {}),
    ...(continues ? { continues } : {}), ...(replaces ? { replaces } : {}),
    ...(into.latest ?? (explicitOpenNow() ? undefined : latest) ? { latest: into.latest ?? latest } : {}),
  };
}

/**
 * The lines after the turn's merges: the plain state line of a thread in `merged` (merged now) named
 * as the target (`after`: the threads once merged), through onTarget. Where it meets a line for the
 * target (the turn's own for it, else one moved there first): the one with words gives the words, so
 * the moved request gets its answer, the kept line's state stays; where both have words, or the kept
 * line is no plain state line and the moved one has words, the kept line stays alone and `dropped`
 * names the moved one (told once by the caller). A wordless moved line meeting one is left out:
 * nothing it said is lost. Every other line is kept as given, in the order given. `place`: each line's place in the
 * turn (turnPlaces), which orders the words joined into one line; without it, the order given. Pure.
 */
export function linesAfterMerges(after: ThreadsFile, cards: readonly CardTag[], merged: ReadonlySet<string>, place: TurnPlace = byIndex): { cards: CardTag[]; dropped: Array<{ thread: string; under: string }> } {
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
  cards.forEach((c, i) => {
    const to = target(c);
    if (!to) return;
    const moved = onTarget(c, to);
    const k = kept.get(to);
    if (k === undefined) { out[i] = moved; kept.set(to, i); return; }
    const into = out[k]!;
    if (!worded(moved)) return;
    if (plainStateLine(into) && !worded(into)) out[k] = withWordsOf(into, moved);
    else dropped.push({ thread: c.thread, under: to });
  });
  // The words a line that stays behind stands under (a merge, close or decision line), after every state line moved
  // (carrierTarget), joined to the line kept on their target, else a line of their own (withCarriers).
  const carriers = cards.flatMap((c, i) => { const to = carrierTarget(after, c, merged, cards); return to ? [{ c: carrierOf(c, to), at: place(c, i), from: c.thread }] : []; });
  const joined = withCarriers(out.flatMap((c, i) => (c ? [{ c, at: place(cards[i]!, i) }] : [])), carriers);
  return { cards: joined.cards, dropped: [...dropped, ...joined.dropped] };
}

/** A line's place in the turn as one number (turnPlaces): `i`, its index in the lines given, breaks a tie. */
export type TurnPlace = (c: CardTag, i: number) => number;
const byIndex: TurnPlace = (_c, i) => i;
/** The scales of a place: lines a message may hold, and lines a turn's list may hold. */
const LINE_SCALE = 10_000;
const LIST_SCALE = 1_000_000;
const placeOf = (message: number, line: number): number => (message * LINE_SCALE + line + 1) * LIST_SCALE;

/**
 * Each line's place in the turn, its message then its line, from `reads` (the turn's messages, oldest first): the newest
 * line of its slot (reply-card-decision.ts lineSlot) as the threads are in `file`, the naming the turn's lines are given in
 * (cardsNow). A line no message holds (a Stop check's held line) comes first. The lines of a turn are not listed in turn
 * order everywhere, so a join by index put an earlier message's words below the answer on the card (review answer-once r3,
 * M1). Pure.
 */
export function turnPlaces(file: ThreadsFile, reads: ReadonlyArray<{ cards: readonly CardTag[] }>): TurnPlace {
  const at = new Map<string, number>();
  reads.forEach((r, m) => r.cards.forEach((c, j) => at.set(lineSlot({ thread: threadIdNow(file, c.thread), merge: c.merge }), placeOf(m, j))));
  return (c, i) => (at.get(lineSlot(c)) ?? 0) + i;
}

/**
 * `lines` (each with its place in the turn, `at`: turnPlaces) with the words of `carriers` (lines of a target with no
 * state: carrierOf) joined in: to the line kept for their thread (the first, never a merge line), else as a line of
 * their own, which a second carrier for that thread joins. A decision or close line kept there holds the reply and
 * these words cannot join it: `dropped` names them, told once (droppedOnMerge), never lost unsaid. A state line or a
 * carrier: the same answer, joined by the turn's rule in the order written (lib/card-turn.ts joinTurnWords: added
 * below a result, in place of holding words), its state, latest and summary kept (2026-12-11 r1); the same words
 * there already (lines one under another share the words above them) add nothing. The one join of a merge line's
 * words, wherever mergeWordsLand sends them. Pure.
 */
export function withCarriers(lines: ReadonlyArray<{ c: CardTag; at: number }>, carriers: ReadonlyArray<{ c: CardTag; at: number; from: string }>): { cards: CardTag[]; dropped: Array<{ thread: string; under: string }> } {
  const out = lines.map((x) => ({ ...x }));
  const kept = new Map<string, number>();
  out.forEach((x, i) => { if (!x.c.merge && !kept.has(x.c.thread)) kept.set(x.c.thread, i); });
  const dropped: Array<{ thread: string; under: string }> = [];
  for (const { c, at, from } of carriers) {
    const to = c.thread;
    const k = kept.get(to);
    if (k === undefined) { kept.set(to, out.length); out.push({ c, at }); continue; }
    const into = out[k]!.c;
    // Interim words a reopening gave a merge line (partHeld) meet the target's decision or close line: dropped in silence, as without the merge line.
    if (!plainStateLine(into) && into.state) { if (!c.partHeld) dropped.push({ thread: from, under: to }); continue; }
    if (!replyPartText(into.part)) { out[k]!.c = into.summary?.trim() ? { ...into, part: c.part! } : withWordsOf(into, c); continue; }
    if (replyPartText(into.part).includes(replyPartText(c.part))) continue;
    const pieces = [pieceOf(into), pieceOf(c)];
    // Two carriers joined: a close or decision line's words among them keep its reading for the whole part.
    const carried = into.state ? undefined : into.carriedState ?? c.carriedState;
    out[k]!.c = { ...into, part: joinTurnWords(out[k]!.at < at ? pieces : pieces.reverse(), { max: REPLY_PART_MAX }).words, ...(carried ? { carriedState: carried } : {}) };
  }
  return { cards: out.map((x) => x.c), dropped };
}

/**
 * threads_explicit_open: a card line's merge= with no words of his merges nothing (mergeLineRefused); merges are calls.
 * Its words go on its own thread, which stays, as that thread's answer (carrierOf, joined to the thread's own line of the
 * turn as a merge's are: withCarriers), and the session is told once where they went (QA 2026-12-18: a node merged two
 * threads by a line, unasked, and his next message there went unanswered; review 6dc082bae6 r1: the refusal alone filed
 * the turn's answer nowhere). With the switch off the lines come back as given. Pure but for `refuse`.
 */
export function mergesAsked(cards: CardTag[], refuse: (...rs: LineRefusal[]) => void): CardTag[] {
  if (!cards.some(mergeLineRefused)) return cards;
  const rest = cards.flatMap((c, i) => (mergeLineRefused(c) ? [] : [{ c, at: i }]));
  const carriers = cards.flatMap((c, i) => (mergeLineRefused(c) && replyPartText(c.part) ? [{ c: carrierOf(c, c.thread), at: i, from: c.thread }] : []));
  const joined = withCarriers(rest, carriers);
  for (const c of cards.filter(mergeLineRefused)) {
    const filed = !replyPartText(c.part) ? '' : joined.dropped.some((d) => d.thread === c.thread) ? `; its words were filed on no card: give them on a line of ${c.thread}` : `; its words were filed as ${c.thread}'s answer`;
    const latest = c.latest ? `; its latest= was not written: give ${c.thread} a line with its state for it` : '';
    refuse(refusal.merge(c, new Error(mergeLineRefusal(c.thread, c.merge!) + filed + latest)));
  }
  return joined.cards;
}

/**
 * Where the words of a line that stays behind go once its thread merged now (`merged`): the target as
 * the threads are `after`, when the line has words (its part: the words above it, or for a merge line
 * a message of words with no line, reply-card-earlier.ts). A close or decision line of that thread: it
 * is refused as gone, never written on the target, but its words are still the reply to his message.
 * A merge line: where mergeWordsLand says. Pure.
 */
function carrierTarget(after: ThreadsFile, c: CardTag, merged: ReadonlySet<string>, lines: readonly CardTag[]): string | undefined {
  if (c.merge) { const land = mergeWordsLand(after, c, lines); return land && 'to' in land ? land.to : undefined; }
  if (plainStateLine(c) || !merged.has(c.thread) || !replyPartText(c.part)) return undefined;
  const to = threadIdNow(after, c.thread);
  return to !== c.thread ? to : undefined;
}

/**
 * Where a merge line's words land at the turn's end: the one rule every reader of them asks (this file's
 * carriers and writeMerges, reply-part-answers.ts partByMessage, reply-card.ts for a merge done before the turn's
 * end). `after`: the threads once the turn's merges are written (or, for a merge done before, as they are).
 *  - its thread is on another thread now (merged by this line, or before the turn's end by the session's own
 *    thread_update or an earlier turn): there, the thread his message is on (`to`);
 *  - its thread went to another task's Threads (thread-tree-merge.ts mergeAcrossTree): told once, never filed
 *    (`across`: wordsAcrossTree);
 *  - the merge was refused: on the target's own plain state line of the turn's `lines`, if it has one (`to`);
 *    else filed nowhere, and the merge's refusal says so (`nowhere`: writeMerges), never silent.
 * Null for a line with no words, or no merge line. 2026-12-11, review answer-once r1 (A M2, B M1). Pure.
 */
export function mergeWordsLand(after: ThreadsFile, c: Pick<CardTag, 'thread' | 'merge' | 'part'>, lines: readonly CardTag[]): { to: string } | { told: 'across' | 'nowhere' } | null {
  if (!c.merge || !replyPartText(c.part)) return null;
  if (after.threads.find((t) => t.id === c.thread)?.movedTo) return { told: 'across' };
  const now = threadIdNow(after, c.thread);
  if (now !== c.thread) return { to: now };
  const target = threadIdNow(after, c.merge);
  return lines.some((y) => y.thread === target && plainStateLine(y)) ? { to: target } : { told: 'nowhere' };
}

/**
 * The words of a line that stays behind (a merge line, or a close or decision line of the thread merged) as a line of
 * the target with no state: its part filed as the answer, nothing else written (cardLines reads no state). A close or
 * decision line's state goes with its words (`carriedState`), so they keep that reading (reply-part-answers.ts). Pure.
 */
export const carrierOf = (c: CardTag, to: string): CardTag => ({
  thread: to, part: c.part!, ...(c.turnTotal !== undefined ? { turnTotal: c.turnTotal } : {}), ...(c.partHeld ? { partHeld: true as const } : {}),
  ...(!c.merge && c.state ? { carriedState: c.state } : {}),
});

/**
 * A merge line with words whose thread went to another task of the tree (thread-tree-merge.ts mergeAcrossTree,
 * `on`): told once, never filed. His message went with the thread to that task's Threads, and a turn's end files
 * a reply's words only on its own task's threads, where its chat and its said places are read; the thread's
 * other lines here are told as gone the same way (cardLines). So the session hears its words reached no card
 * and can say them there (2026-12-11 r1). `decision`: the line carried a decision on its target (CardTag `rides`),
 * which is not put to him there either: told with or without words, naming it, as the store-refused merge says
 * (review r23a r2, N1). Pure.
 */
export function wordsAcrossTree(c: CardTag, on: { task: string; title: string }, decision = false): LineRefusal[] {
  const worded = !!replyPartText(c.part);
  if (!worded && !decision) return [];
  const lost = [...(decision ? [`the decision on ${c.merge} its line carried was not put to him`] : []), ...(worded ? ['the words above its merge line were not filed as his answer'] : [])].join(', and ');
  return [refusal.unread(`${c.thread} was merged into ${c.merge} on ${on.title} (${on.task}), another task's Threads: ${lost}, as a reply's ${decision ? 'lines are written' : 'words are filed'} only on your own task's threads`, c.thread)];
}

/**
 * The turn's lines with the words of its merge lines done before the turn's end (of `turn`, every line the turn's
 * messages read: those reply-card-decision.ts mergeDoneAlready finds, left out of the lines as nothing to write) joined
 * in where mergeWordsLand says: the thread his message is on now (review answer-once r1, B M1: the session merged it
 * itself this turn, or an earlier turn did), each joined at its place in the turn (`reads`, its messages oldest first:
 * turnPlaces). (One done across the tree is no merge done here: writeMerges refuses it and tells its words.) Pure but
 * for `refuse`.
 */
export function withDoneMerges(file: ThreadsFile, cards: readonly CardTag[], reads: ReadonlyArray<{ cards: readonly CardTag[] }>, refuse: (...rs: LineRefusal[]) => void): CardTag[] {
  const carriers = reads.flatMap((r, m) => r.cards.flatMap((c, j) => {
    const land = c.merge && mergeDoneAlready(file, c) ? mergeWordsLand(file, c, cards) : null;
    return land && 'to' in land ? [{ c: carrierOf(c, land.to), at: placeOf(m, j) + cards.length, from: c.thread }] : [];
  }));
  if (!carriers.length) return [...cards];
  const place = turnPlaces(file, reads);
  const now = withCarriers(cards.map((c, i) => ({ c, at: place(c, i) })), carriers);
  refuse(...now.dropped.map(droppedOnMerge));
  return now.cards;
}

/** What a moved line that lost its words to the target's own line is told (review 2026-12-10 r1, M3). */
export const droppedOnMerge = (d: { thread: string; under: string }): LineRefusal =>
  refusal.unread(`${d.thread} was merged into ${d.under} this turn, and another line of the reply gives ${d.under} its own words: one line per thread, so the words on the ${d.thread} line were not filed`, d.thread);

/**
 * The turn's lines once its merges are written (reply-card.ts writeCards): `cards`, the lines to write,
 * and `all`, every line of the turn (said places and part answers read them), each through
 * linesAfterMerges for the threads `merged` now (`after`: the threads as they are then, read only when a thread
 * merged or a merge line was refused). A thread merged now: its plain state line is written on the target; a merge
 * line's words land where mergeWordsLand says. A moved line that lost its words goes to `refuse`, once. `place`: each
 * line's place in the turn (turnPlaces, read before the merges).
 */
export async function afterMerges(taskId: string, given: readonly CardTag[], every: readonly CardTag[], merged: ReadonlySet<string>, refuse: (...rs: LineRefusal[]) => void, place?: TurnPlace, unridden: ReadonlySet<string> = new Set()): Promise<{ cards: CardTag[]; all: CardTag[] }> {
  // A decision a merge line carried whose merge did not go through here (writeMerges `unridden`) is not written.
  const [rode, all] = [given, every].map((cs) => cs.filter((c) => !c.rides || !unridden.has(c.rides)));
  // A line through a merged id writes no title, and one kept apart nothing; its words still file from `all` (reply-card-named.ts).
  const cards = (await import('./reply-card-named.js')).namedLinesNow(rode!, refuse);
  if (!merged.size && !cards.some((c) => c.merge)) return { cards: [...cards], all: [...all] };
  const after = await (await import('./threads-store.js')).readThreads(taskId);
  const now = linesAfterMerges(after, cards, merged, place);
  refuse(...now.dropped.map(droppedOnMerge));
  return { cards: now.cards, all: linesAfterMerges(after, all, merged, place).cards };
}

/**
 * The turn's merge lines, written before its other lines (reply-card.ts writeCards), each through
 * merge_into's own write (thread-tree-merge.ts, else threads-store.ts mergeThread) with the turn that
 * answers him; before them (threads_followup_joins) each line's under= that is the merge of the
 * thread his message opened this turn (thread-followup-joins.ts joinLines). A thread merged goes into
 * `applied` and `closing`, a refused merge to `refuse`. Returns the threads joined by their under=,
 * whose under= is then not written. Moved out of reply-card.ts to keep it under 500 lines.
 * A decision the merge line carried (CardTag `rides`, lib/card-merge-line.ts) is one unit with it: when the merge is
 * refused or goes across the tree, its thread goes into `unridden` (the decision is not written) and the words above
 * the line, the decision's, are told where they went, once, as the merge's own words are (QA r23 review r1, B 3, A L2).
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
      const [{ mergeAcrossTree }, store] = await Promise.all([import('./thread-tree-merge.js'), import('./threads-store.js')]);
      // `words`: he asked to combine them (thread_update's merge_into with user_words). This reply
      // answers his question on the thread it merges (thread-question.ts questionAnswered).
      const opts = { replyTurn: x.turn, ...(c.words ? { userWords: c.words } : {}) };
      const across = await mergeAcrossTree({ from: task, threadId: c.thread, intoId: c.merge!, by, opts });
      // Across the tree: the words above the line, and a decision it carried, are told once, never filed there (wordsAcrossTree).
      if (across) { x.refuse(...wordsAcrossTree(c, across.on, !!rider)); if (rider) x.unridden?.add(c.thread); } else await store.mergeThread(task.id, c.thread, c.merge!, by, opts);
      merged(c.thread);
    } catch (err) {
      // Refused: its words go on the target's own line of the turn (linesAfterMerges), else nowhere, and the refusal says
      // where (mergeWordsLand). Its thread went across the tree before this turn: its words are told once (review answer-once r2).
      const file = await (await import('./threads-store.js')).readThreads(task.id);
      const land = mergeWordsLand(file, c, lines);
      const on = land && 'told' in land && land.told === 'across' ? file.threads.find((t) => t.id === c.thread)?.movedTo : undefined;
      if (rider) x.unridden?.add(c.thread);
      const why = rider ? new Error(`${err instanceof Error ? err.message : String(err)}; the decision on ${c.merge} its line carried was not put to him either`) : err;
      x.refuse(refusal.merge(c, why, land && 'to' in land ? { on: land.to } : land?.told === 'nowhere' ? 'nowhere' : undefined), ...(on ? wordsAcrossTree(c, on) : []));
    }
  }
  return joined;
}
