/**
 * A card line for a thread another node holds, whichever node that is (a task below, a lead above, an
 * unrelated task; a moved copy here names the node it moved to; an id merged there names the thread
 * it went into), is written there as thread_update by this task would write it (2026-12-18, the user:
 * "anyone can append to task"; 2026-12-19: "every task can change the thread status"; 2026-12-21: no
 * rule of its own keeps a line off another node's thread): its state, its words and its latest= as the
 * TL;DR, on a card waiting on him too; a decision line as the holder's own decision line writes it
 * (reply-card-decision.ts needsPatch, the store's checks); a close on his words (state done with words,
 * his message read on this task's own Threads where he wrote it: thread-elsewhere.ts hisWordsOn); a
 * merge into any thread, on any node (thread-tree-merge.ts mergeAcrossNodes), its words filed as his
 * answer on the thread it went into and a decision it carried written there. His message stays in
 * this task's chat; the holder hears what changed (thread-holder-told.ts). What stays refused is what
 * the holder's own line meets: a closed thread (one Walnut settled within the day opens again for a
 * line with news, as for the holder), the store's own refusals. An id no
 * node holds is left for the own-thread write, which refuses it (reply-card-decision.ts
 * notOpenReason). The names say "below" for where this began (threads_explicit_open: a lead's line on
 * its task below).
 */
import { answerSaid, answersNow, toAnswer } from './answer-said.js';
import { readBefore } from './reply-turn-read.js';
import { writtenByTurn } from './turn-wrote.js';
import { replyPartText } from './reply-part.js';
import { saidLinesNow, withStored, type SaidLine } from './reply-said.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { type SaidRefusal } from './thread-requests-said.js';
import { idsLeft } from './request-by-id.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { saysOfHis, writeRequestWords } from './request-words-write.js';
import type { CardTag } from '../../lib/card-tag.js';
import { noteLineWrote, type TurnBound } from './reply-card-op.js';
import { movedAway, threadIdNow, type OrgThread, type ThreadPatch, type ThreadsFile } from './threads-model.js';
import { closedWhy, closeReply, closesNow, needsPatch, notOpenReason, unclosed } from './reply-card-decision.js';
import { mergeLineRefused, mergeLineRefusal } from './thread-agent-files-switch.js';
import { closedByHim, opensForNews } from './thread-closed-by.js';
import { descriptionOf } from './thread-reply-view.js';
import { ownPlaces, writeAlso } from './thread-requests-also.js';
import { carrierOf, placedOn } from './turn-words.js';
import { untilError } from './reply-card-until.js';
import { hisSnoozeNote, snoozeRaisedNote } from './thread-snooze-times.js';
import { defaultWaitWords, waitNote } from './thread-wait-time.js';
import type { Task } from '../types.js';

/**
 * A line that says of itself it is no news for him: working or waiting, with no `update`.
 * On another task's thread its words stay in the writer's chat and only the state and the TL;DR are written.
 * Written there, a progress note was one more reply for him to read and took the place of the whole one the
 * holder had just written (2026-12-24; docs/reference/threads.md, "Progress is one line").
 */
const noNews = (c: CardTag): boolean => !c.merge && !c.words && !c.update && (c.state === 'working' || c.state === 'waiting') && replyIsCardNow();
const wordsOf = (c: CardTag): string => replyPartText(c.part) || c.summary?.trim() || '';
/** The line's TL;DR; a progress line that gives only a summary says it there. */
const tldrOf = (c: CardTag): string | undefined => c.latest ?? (noNews(c) ? c.summary?.trim() || undefined : undefined);

/**
 * What the store is told of the reply a line writes there: the line's own word (reply-said.ts), under the id the
 * thread has now. None when no reply is written. A `done` line is a result he has not read: whether it is
 * finished with nothing new for him is the Done check's to say (done-turn-end.ts), which reads only the lines
 * of the writer's own threads; a close on his words keeps it.
 */
function saidThere(c: CardTag, id: string, replied: boolean): SaidLine[] | undefined {
  const said = replied ? saidLinesNow([{ ...c, thread: id }]) : undefined;
  return closesNow(c) ? said : said?.map(({ done: _d, ...s }) => s);
}

/** What a state line writes on another node's thread: its state as a thread's, its words, its TL;DR, its wait's end. Null for a line that is not this kind. */
export function belowPatch(c: CardTag): ThreadPatch | null {
  if (c.merge || !c.state || c.state === 'needs' || c.words) return null;
  const state = c.state === 'waiting' || c.aside ? 'pending' : c.state === 'done' ? 'answered' : c.state;
  const words = noNews(c) ? '' : wordsOf(c);
  const latest = tldrOf(c);
  return { state, ...(words ? { reply: words } : {}), ...(latest ? { latest } : {}), ...(c.until ? { snooze: c.until } : {}) } as ThreadPatch;
}

/** The node that holds thread `id` now when it is not one of `taskId`'s own, with the thread that lives on; null for an id no node holds. */
export async function holderOf(taskId: string, id: string): Promise<{ node: string; thread: OrgThread } | null> {
  return (await (await import('./thread-elsewhere.js')).holdersOf(taskId, [id])).get(id) ?? null;
}

export interface BelowRefusal { why: string; standing: boolean }

/**
 * Why a line for `t`, a thread another node holds, is not written there, or null, in the order the
 * holder's own line meets them (reply-card.ts cardLines, the Stop check): a closed thread takes no line
 * (`standing`: he closed it himself, told once), unless Walnut or an agent closed it; a close on
 * his own words, a decision line and a merge are the store's to judge, as for the holder. Pure.
 */
export function belowRefusal(t: OrgThread, c: CardTag): BelowRefusal | null {
  if (t.closed && !opensForNews(t)) return { why: closedWhy(t), standing: closedByHim(t) };
  return null;
}

/**
 * The patch for `t` a line makes: a decision line's as the holder's own (needsPatch), else belowPatch,
 * its state as the line says it. A thread Walnut or an agent closed opens again only for a line
 * whose words are his to read and the card does not say (status-thread-line.ts lineOutcome); else none.
 */
export function belowPatchOn(t: OrgThread, c: CardTag, op?: TurnBound): ThreadPatch | null {
  if (c.state === 'needs' && !c.merge && !t.closed) return needsPatch(t, c, op);
  const p = belowPatch(c);
  if (!p) return null;
  if (t.closed) {
    if (!opensForNews(t)) return null;
    // A progress line only tells: its words are the TL;DR, and the answer he read stays.
    if (noNews(c)) { const latest = p.latest ?? wordsOf(c); return latest ? { latest } as ThreadPatch : null; }
    if (c.state === 'done' || !p.reply?.trim() || p.reply.trim() === descriptionOf(t)?.trim()) return null;
    return { ...p, reopen: true } as ThreadPatch;
  }
  return p;
}

/**
 * The lines left for this task's own write: each one for a thread another node holds is out, written
 * there, its refusal to `refuse`. `at`: the turn's end, which places its mark (turn-wrote.ts). An
 * outrun end (a newer one was read first) writes none there and says so.
 */
export async function linesForBelow(task: Pick<Task, 'id'>, sessionId: string, cards: CardTag[], refuse: (...rs: LineRefusal[]) => void, opts: { at?: string; outrun?: boolean; op?: TurnBound } = {}): Promise<CardTag[]> {
  if (!cards.length) return cards;
  const store = await import('./threads-store.js');
  // A thread handed on keeps a moved copy here: it is written where it lives now (review 2026-12-18 F4).
  const own = new Set((await store.readThreads(task.id)).threads.filter((t) => !t.movedTo).map((t) => t.id));
  // A decision a merge line carried (`rides`) is the merge's, written with it or told with it (reply-card-merged.ts writeMerges).
  // A line with words and no state (a merge's words carried to its target) is filed as his answer where the thread lives (reply-part-answers.ts filePartAnswers).
  const foreign = cards.filter((c) => !own.has(c.thread) && !c.rides && (c.state || c.merge));
  if (!foreign.length) return cards;
  const elsewhere = await import('./thread-elsewhere.js');
  // Every foreign id of the turn in one pass (thread-holder-find.ts findThreadHolders).
  const holders = await elsewhere.holdersOf(task.id, foreign.map((c) => c.thread));
  const { resolveThreadCaller } = await import('./thread-caller.js');
  const { source } = await resolveThreadCaller(sessionId).catch(() => ({ source: undefined }));
  const { tellHolder } = await import('./thread-holder-told.js');
  const by = `task:${task.id}` as const;
  const mark = { sid: sessionId, at: opts.at ?? new Date().toISOString() };
  const now = opts.at ? Date.parse(opts.at) : Date.now();
  const readTo = readBefore(sessionId); // this turn's own reading is noted once its lines are written
  const taken = new Set<CardTag>();
  // What a merge there carried: its words, filed as his answer on the thread it went into, and a decision it carried, written there (as reply-card-merged.ts writeMerges does on this node).
  const after: CardTag[] = [];
  const carried = (c: CardTag): void => {
    const rider = cards.find((d) => d.rides === c.thread && d.thread === c.merge);
    if (rider) { taken.add(rider); after.push((({ rides: _r, ...d }) => d as CardTag)(rider)); }
    if (replyPartText(c.part)) after.push(carrierOf(c, c.merge!));
  };
  for (const given of foreign) {
    const hit = holders.get(given.thread);
    if (!hit) continue;
    taken.add(given);
    const { node, thread: t } = hit;
    let c = placedOn(t, given, mark.at);
    refuse(...idsLeft(t, c).map(refusal.said)); // before the line is written, whatever it comes to
    if (opts.outrun) { refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}, and this turn's end was read after a newer one: its line was not written there; give it again in your next reply if it still stands`, false)); continue; }
    const no = belowRefusal(t, c);
    if (no) { refuse(refusal.gone(c, no.why, true, no.standing)); continue; }
    // Each write is this task's, as its thread_update on that thread would be, and its turn wrote it.
    try {
      const hisWords = c.words ? await elsewhere.hisWordsOn(task.id, c.words) : undefined;
      // What the line says of its reply goes with the write (saidThere): without it the store guessed news from the length.
      const saidOut: SaidRefusal[] = [];
      // The turn's answers there for other Requests than the line's: before it, or after a line that opens a closed card.
      const also = await writtenByTurn(mark, () => writeAlso(node, [{ ...c, thread: t.id }], mark.at, { said: saidOut }, { newsOnly: true, ...(readTo ? { readTo } : {}) }));
      let closed = false;
      // Read again now: a turn beside this one may have written it since.
      if (c.words && answersNow((await store.readThreads(node)).threads.find((x) => x.id === t.id) ?? t, c)) {
        c = toAnswer(c);
        const no = await answerSaid(node, t.id, c.words!, { writer: task.id, ...(c.answersId ? { decision: c.answersId } : {}) });
        if (no) refuse(refusal.words(c, no.why)); else if (c.keptOpen) refuse(refusal.keptOpen(c));
        c = (({ words: _w, keptOpen: _k, ...rest }) => rest as CardTag)(c);
      }
      if (closesNow(c)) try {
        const said = saidThere(c, t.id, true);
        const after = await writtenByTurn(mark, () => store.patchThread(node, t.id, { close: 'acked', user_words: c.words, ...closeReply(c) }, by, source, { turnAt: mark.at, ...(hisWords ? { hisWords } : {}), ...(said ? { said, saidOut } : {}) }));
        await tellHolder(node, task.id, t, after);
        closed = true;
      } catch (err) {
        if (!c.close) throw err;
        // A close not made: the answer it ends is still filed, as on the writer's own card.
        refuse(refusal.close(c, err));
        c = unclosed(c);
      }
      if (c.merge) {
        const file = await store.readThreads(node);
        const intoId = threadIdNow(file, c.merge);
        if (file.threads.some((x) => x.id === intoId && !movedAway(x))) {
          await writtenByTurn(mark, () => store.mergeThread(node, t.id, intoId, by, { ...(c.words ? { userWords: c.words } : {}), ...(hisWords ? { hisWords } : {}) }));
          await tellHolder(node, task.id, t, undefined, intoId);
        } else {
          // The target lives on another node: the thread moves there and is merged there (thread-tree-merge.ts).
          const { mergeAcrossNodes } = await import('./thread-tree-merge.js');
          await writtenByTurn(mark, () => mergeAcrossNodes({ from: node, threadId: t.id, intoId: c.merge!, by, opts: { ...(c.words ? { userWords: c.words } : {}), ...(hisWords ? { hisWords } : {}) } }));
        }
        carried(c);
      } else if (!closed) {
        const wrong = c.until ? untilError(c.until, mark.at) : null;
        const patch = belowPatchOn(t, wrong ? { ...c, until: undefined } : c, opts.op);
        if (!patch || !Object.keys(patch).length) { await writtenByTurn(mark, also.opened); await writtenByTurn(mark, also.kept); refuse(...saidOut.map(refusal.said)); continue; }
        if (c.also) [c] = ownPlaces((await store.readThreads(node)).threads, [{ ...c, thread: t.id }], mark.at, saidOut) as [CardTag];
        const said = withStored(saidThere(c, t.id, !!patch.reply), new Set([...also.stored].map(() => t.id)));
        const after = await writtenByTurn(mark, () => store.patchThread(node, t.id, patch, by, source, { author: true, ...(said ? { said, saidOut } : {}) }));
        if (c.state === 'needs') noteLineWrote([after]);
        if (wrong) refuse(refusal.until(c, wrong, after.snoozed?.until));
        else if (waitNote(after, patch, by)) refuse(refusal.noUntil(c, defaultWaitWords(after.snoozed!.byDefault!)));
        const raised = snoozeRaisedNote(after, patch.snooze, by);
        if (raised) refuse(refusal.shortUntil(c, raised));
        const his = hisSnoozeNote(after, patch.snooze, by);
        if (his) refuse(refusal.hisSnooze(c, his));
        await writtenByTurn(mark, also.opened); await writtenByTurn(mark, also.kept);
        // What the line says of his newest message there (its title, the question it asks again), as on the writer's own card.
        if (saysOfHis(c)) saidOut.push(...await writtenByTurn(mark, () => writeRequestWords(node, [{ ...c, thread: t.id }], (_t, m) => Date.parse(m.at) <= Date.parse(mark.at))));
        await tellHolder(node, task.id, t, after);
      }
      refuse(...saidOut.map(refusal.said));
    } catch (err) {
      if (c.merge) refuse(refusal.merge(c, err));
      else if (closesNow(c)) refuse(refusal.close(c, err));
      else refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}; your line was not written there: ${err instanceof Error ? err.message : String(err)}`, false));
    }
  }
  const rest = taken.size ? cards.filter((c) => !taken.has(c)) : cards;
  return after.length ? [...rest, ...(await linesForBelow(task, sessionId, after, refuse, opts))] : rest;
}
