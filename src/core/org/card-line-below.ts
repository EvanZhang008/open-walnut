/**
 * A card line for a thread another node holds, whichever node that is (a task below, a lead above, an
 * unrelated task; a moved copy here names the node it moved to; an id merged there names the thread
 * it went into), is written there as thread_update by this task would write it (any task may append to
 * another task's thread and change its status, so no rule of its own keeps a line off another node's
 * thread): its state, its words and its latest= as the
 * TL;DR, on a card waiting on the user too; a decision line as the holder's own decision line writes it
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
import { answeredBelow } from './reply-card-answers.js';
import { notRead, queuedLines, queuedOnCards } from './reply-queued.js';
import { readBefore } from './reply-turn-read.js';
import { writtenByTurn } from './turn-wrote.js';
import { readOfHis, replyPartText, turnMessages, type ReadOfHis } from './reply-part.js';
import { sawMessage, type ReplySaw } from './reply-card-saw.js';
import type { ReplyTurn } from './thread-question.js';
import type { ThreadMessage } from './thread-message-types.js';
import { onlyTold, saidOfLines, withStored, type SaidLine } from './reply-said.js';
import { type SaidRefusal } from './thread-requests-said.js';
import { idsLeft } from './request-by-id.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { showsNoChoices } from './reply-card-asks.js';
import { writeRequestWords } from './request-words-write.js';
import type { CardTag } from '../../lib/card-tag.js';
import { noteLineWrote, type TurnBound } from './reply-card-op.js';
import { movedAway, threadIdNow, type OrgThread, type ThreadPatch, type ThreadsFile } from './threads-model.js';
import { closedWhy, closeReply, closesNow, needsPatch, unclosed } from './reply-card-decision.js';
import { closedByHim, opensForNews } from './thread-closed-by.js';
import { descriptionOf } from './thread-reply-view.js';
import { ownPlaces, withAllAnswered, writeAlso } from './thread-requests-also.js';
import { carrierOf, placedOn } from './turn-words.js';
import { untilError } from './reply-card-until.js';
import { hisSnoozeNote, snoozeRaisedNote } from './thread-snooze-times.js';
import { DEFAULT_WAIT_WORDS, waitNote } from './thread-wait-time.js';
import type { Task } from '../types.js';
import { keptFromTask, keptWords } from './thread-kept-from.js';

/**
 * A line that says of itself it is no news for him (reply-said.ts onlyTold).
 * On another task's thread its words stay in the writer's chat and only the state and the TL;DR are written.
 * Written there, a progress note would be one more reply for the user to read and would take the place of the
 * whole one the holder wrote (docs/reference/threads.md, "Progress is one line").
 */
const noNews = (c: CardTag): boolean => !c.merge && !c.words && onlyTold(c);
const wordsOf = (c: CardTag): string => replyPartText(c.part) || c.summary?.trim() || '';
/** The line's TL;DR; a progress line that gives only a summary says it there. */
const tldrOf = (c: CardTag): string | undefined => c.latest ?? (noNews(c) ? c.summary?.trim() || undefined : undefined);

/**
 * What the store is told of the reply a line writes there: the line's own word (reply-said.ts), under the id the
 * thread has now. None when no reply is written. A `done` line there is a result he has not read,
 * never stored acknowledged; a close on his words keeps it. `turn`: its end, what the turn before it had read, and what it read of his
 * there, so that words naming none of his are taken as on the writer's own card (answeredNone, onPress).
 */
function saidThere(c: CardTag, id: string, replied: boolean, turn?: { at: string; readTo: string | undefined; his: ReadOfHis }): SaidLine[] | undefined {
  const { at, readTo, his } = turn ?? {}, asksNone = his === 'none' ? { answeredNone: true as const } : his === 'press' ? { onPress: true as const } : {};
  // Where the turn began is not known: a line that names a message of his had all he wrote there by its end before it.
  const read = readTo ?? (c.continues?.length && !c.kept ? at : undefined);
  const said = replied ? saidOfLines([{ ...c, thread: id }]).map((s) => ({ ...s, ...asksNone, ...(read ? { readTo: read } : {}) })) : undefined;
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

/** The threads other tasks hold that `cards` name (`file`: this task's own). Read before any line is written, for what the turn's words on them can answer (turn-arrivals.ts). */
export async function heldByOthers(taskId: string, file: Pick<ThreadsFile, 'threads'>, cards: readonly CardTag[]): Promise<OrgThread[]> {
  const own = new Set(file.threads.filter((t) => !t.movedTo).flatMap((t) => [t.id, ...(t.was ?? [])])), ids = [...new Set(cards.map((c) => c.thread))].filter((id) => !own.has(id));
  if (!ids.length) return [];
  return [...(await (await import('./thread-elsewhere.js')).holdersOf(taskId, ids)).values()].flatMap((x) => (x ? [x.thread] : []));
}

/**
 * The lines left for this task's own write: each one for a thread another node holds is out, written
 * there, its refusal to `refuse`. `at`: the turn's end, which places its mark (turn-wrote.ts). An
 * outrun end (a newer one was read first) writes none there and says so. `turn`: the turn itself, where it began (reply-turn-read.ts replyTurnOf); `held`: takes the
 * threads read there, whose messages of his the turn read too (reply-turn-read.ts noteRead).
 */
export async function linesForBelow(task: Pick<Task, 'id'>, sessionId: string, cards: CardTag[], refuse: (...rs: LineRefusal[]) => void, opts: { at?: string; outrun?: boolean; trace?: string; op?: TurnBound; turn?: ReplyTurn; held?: OrgThread[]; unread?: ReplySaw['unread'] } = {}): Promise<CardTag[]> {
  if (!cards.length) return cards;
  const store = await import('./threads-store.js');
  // A thread handed on keeps a moved copy here: it is written where it lives now.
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
  const mark = { sid: sessionId, at: opts.at ?? new Date().toISOString(), queued: await queuedLines(sessionId, opts.trace !== undefined ? { trace: opts.trace, ...(opts.at ? { endedAt: opts.at } : {}) } : {}), late: opts.unread };
  const readTo = opts.turn?.after ?? readBefore(sessionId), span: ReplyTurn = opts.turn ?? { sid: sessionId, upTo: mark.at, ...(readTo ? { after: readTo } : {}) }; // this turn's own reading is noted once its lines are written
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
    // A card line is never a plain message: on a thread kept from this task it writes nothing, and its refusal says the id alone (thread-kept-write.ts).
    if (await keptFromTask(task.id, node, t)) { refuse(refusal.gone(given, keptWords(t.id), false)); continue; }
    opts.held?.push(t);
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
      const queued = await queuedOnCards([t], sessionId, { own: mark.queued }), seen = notRead(queued, opts.unread);
      // His messages there the turn read, by the same rule as on the writer's own card (reply-card.ts writeCards).
      const sees = (x: OrgThread, m: ThreadMessage): boolean => sawMessage(x, m, { queued, endedAt: mark.at, ...(opts.unread ? { unread: opts.unread } : {}) }), ofTurn = (x: OrgThread): ThreadMessage[] => turnMessages(x, span, (m) => sees(x, m));
      const heard = readOfHis(t, ofTurn(t));
      const also = await writtenByTurn(mark, () => writeAlso(node, [{ ...c, thread: t.id }], mark.at, { said: saidOut }, { newsOnly: true, ...(readTo ? { readTo } : {}), ...seen, readHis: () => heard }));
      let closed = false;
      c = await answeredBelow(node, t, c, task.id, refuse);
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
          await writtenByTurn(mark, () => mergeAcrossNodes({ from: node, threadId: t.id, intoId: c.merge!, by, asker: task.id, opts: { ...(c.words ? { userWords: c.words } : {}), ...(hisWords ? { hisWords } : {}) } }));
        }
        carried(c);
      } else if (!closed) {
        const wrong = c.until ? untilError(c.until, mark.at) : null;
        const patch = belowPatchOn(t, wrong ? { ...c, until: undefined } : c, opts.op);
        if (!patch || !Object.keys(patch).length) { await writtenByTurn(mark, also.opened); await writtenByTurn(mark, also.kept); refuse(...saidOut.map(refusal.said)); continue; }
        if (c.also) [c] = ownPlaces((await store.readThreads(node)).threads, [{ ...c, thread: t.id }], mark.at, saidOut, seen.unread, () => heard) as [CardTag];
        else if (heard !== 'none' && heard !== 'press') c = withAllAnswered((await store.readThreads(node)).threads.find((x) => x.id === t.id) ?? t, c, mark.at, seen.unread, readTo);
        const said = withStored(saidThere(c, t.id, !!patch.reply, { at: mark.at, readTo, his: heard }), new Map([...also.stored.values()].map((at) => [t.id, at])));
        const after = await writtenByTurn(mark, () => store.patchThread(node, t.id, patch, by, source, { author: true, ...(readTo ? { readTo } : {}), ...(said ? { said, saidOut } : {}) }));
        if (c.state === 'needs') {
          noteLineWrote([after], opts.op, t.replyAt);
          // Up with no choices at all, none of its line's nor kept from the one it names: he sees no buttons (reply-card.ts toldNoChoices).
          if (!c.options?.length && showsNoChoices(after)) refuse(refusal.noOptions(t.id, after.ask ?? c.ask ?? ''));
        }
        if (wrong) refuse(refusal.until(c, wrong, after.snoozed?.until));
        else if (waitNote(after, patch, by)) refuse(refusal.noUntil(c, DEFAULT_WAIT_WORDS));
        const raised = snoozeRaisedNote(after, patch.snooze, by);
        if (raised) refuse(refusal.shortUntil(c, raised));
        const his = hisSnoozeNote(after, patch.snooze, by);
        if (his) refuse(refusal.hisSnooze(c, his));
        await writtenByTurn(mark, also.opened); await writtenByTurn(mark, also.kept);
        // What the line says of his newest message there (its title, the question it asks again), and what the turn read and left waiting, as on the writer's own card.
        saidOut.push(...await writtenByTurn(mark, () => writeRequestWords(node, [{ ...c, thread: t.id }], sees, new Set(), ofTurn, false)));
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
