/**
 * A card line for a thread another node holds, whichever node that is (a task below, a lead above, an
 * unrelated task; a moved copy here names the node it moved to; an id merged there names the thread
 * it went into), is written there as thread_update by this task would write it (2026-12-18, the user:
 * "anyone can append to task"; 2026-12-19: "every task can change the thread status"): its state, its
 * words and its latest= as the TL;DR; a close on his words (state done with words, his message read
 * on this task's own Threads where he wrote it: thread-elsewhere.ts hisWordsOn); a merge into another
 * thread of the same holder. His message stays in this task's chat; the holder hears what changed
 * (thread-holder-told.ts). What stays refused is what the holder's own line meets (reply-card.ts
 * cardLines, the Stop check): a closed thread (one Walnut settled within the day opens again for a
 * line with news, as for the holder), a line that would end his pending decision (another node's
 * write never settles it), a TL;DR that is no TL;DR, the store's own refusals. A decision line is not
 * written on another node's thread: a decision needs user_kind, which only thread_update carries. An
 * id no node holds is left for the own-thread write, which refuses it (reply-card-decision.ts
 * notOpenReason). The names say "below" for where this began (threads_explicit_open: a lead's line on
 * its task below); reply-card.ts, which calls linesForBelow, is another task's file today.
 */
import { writtenByTurn } from './turn-wrote.js';
import { replyPartText } from './reply-part.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import type { CardTag } from '../../lib/card-tag.js';
import { movedAway, threadIdNow, type OrgThread, type ThreadPatch, type ThreadsFile } from './threads-model.js';
import { openNotWaiting } from './thread-view.js';
import { tldrRefusal } from './thread-tldr-check.js';
import { closedWhy, closesNow, notOpenReason } from './reply-card-decision.js';
import { mergeLineRefused, mergeLineRefusal } from './thread-agent-files-switch.js';
import { closedByHim, opensForLine } from './thread-closed-by.js';
import { waitsElsewhereWords } from './thread-named-verdict.js';
import { descriptionOf } from './thread-reply-view.js';
import type { Task } from '../types.js';

/** What a state line writes on another node's thread: its state as a thread's, its words, its TL;DR. Null for a line that is not this kind. */
export function belowPatch(c: CardTag): ThreadPatch | null {
  if (c.merge || !c.state || c.state === 'needs' || c.words) return null;
  const state = c.state === 'waiting' ? 'pending' : c.state === 'done' ? 'answered' : c.state;
  const words = replyPartText(c.part) || c.summary?.trim() || '';
  return { state, ...(words ? { reply: words } : {}), ...(c.latest ? { latest: c.latest } : {}) } as ThreadPatch;
}

/** The node that holds thread `id` now when it is not one of `taskId`'s own, with the thread that lives on; null for an id no node holds. */
export async function holderOf(taskId: string, id: string): Promise<{ node: string; thread: OrgThread } | null> {
  return (await (await import('./thread-elsewhere.js')).holdersOf(taskId, [id])).get(id) ?? null;
}

/** What a decision line on another node's thread is told: thread_update puts a decision to him, with user_kind. */
export const NEEDS_ELSEWHERE = (id: string, node: string): string =>
  `${id} is on the Threads of ${node}: a decision line is written only on a thread of this task; to put a decision to him on ${id}, call thread_update {"id":"${id}","state":"needs","reply":"...","user_kind":"...","user_kind_why":"...","options":[...]} (a decision needs user_kind)`;

/** A line that says a thread's matter is over (answered, done): on a thread that waits on him it would end his decision (as reply-card.ts endsDecision). */
const endsDecision = (state: string | undefined): boolean => state === 'answered' || state === 'done';

export type BelowRefusal = { kind: 'closed'; why: string; standing: boolean } | { kind: 'needs' | 'waits' | 'tldr'; why: string } | { kind: 'quiet' };

/**
 * Why a line for `t`, a thread another node holds, is not written there, or null, in the order the
 * holder's own line meets them (reply-card.ts cardLines, the Stop check): a closed thread takes no line
 * (`standing`: he closed it himself, told once), unless Walnut settled it within the day; a close on
 * his own words is the store's to judge, a decision waiting on him included, as for the holder; a
 * decision line goes by thread_update; a line that would end his pending decision is refused, and a
 * working or waiting line there writes nothing (`quiet`); a merge is the store's to judge; a TL;DR is
 * checked as every door's (thread-tldr-check.ts). Pure but for the TL;DR check's switch.
 */
export function belowRefusal(t: OrgThread, c: CardTag, node = '', now: number = Date.now()): BelowRefusal | null {
  if (t.closed && !opensForLine(t, now)) return { kind: 'closed', why: closedWhy(t), standing: closedByHim(t) };
  if (closesNow(c)) return null;
  if (c.state === 'needs') return { kind: 'needs', why: NEEDS_ELSEWHERE(t.id, node) };
  if (!c.merge && !openNotWaiting({ ...t, closed: undefined })) return endsDecision(c.state) ? { kind: 'waits', why: waitsElsewhereWords(t.id) } : { kind: 'quiet' };
  const tldr = c.latest && !c.merge ? tldrRefusal(t, c.latest) : null;
  return tldr ? { kind: 'tldr', why: tldr } : null;
}

/**
 * The patch for `t` a state line makes: belowPatch, keeping an answer he has not read in view (a
 * working or waiting line takes no state off an answered card, as the holder's own line keeps it:
 * status-thread-line.ts). A thread Walnut settled within the day opens again only for a line whose
 * words the card does not say (status-thread-line.ts lineOutcome); else none.
 */
export function belowPatchOn(t: OrgThread, c: CardTag, now: number = Date.now()): ThreadPatch | null {
  const p = belowPatch(c);
  if (!p) return null;
  if (t.closed) {
    if (!opensForLine(t, now) || c.state === 'done' || !p.reply?.trim() || p.reply.trim() === descriptionOf(t)?.trim()) return null;
    return { ...p, reopen: true } as ThreadPatch;
  }
  if (t.state === 'answered' && (p.state === 'working' || p.state === 'pending')) { const { state: _s, ...rest } = p; return rest as ThreadPatch; }
  return p;
}

/**
 * The lines left for this task's own write: each one for a thread another node holds is out, written
 * there, its refusal to `refuse`. `at`: the turn's end, which places its mark (turn-wrote.ts). An
 * outrun end (a newer one was read first) writes none there and says so.
 */
export async function linesForBelow(task: Pick<Task, 'id'>, sessionId: string, cards: CardTag[], refuse: (...rs: LineRefusal[]) => void, opts: { at?: string; outrun?: boolean } = {}): Promise<CardTag[]> {
  if (!cards.length) return cards;
  const store = await import('./threads-store.js');
  // A thread handed on keeps a moved copy here: it is written where it lives now (review 2026-12-18 F4).
  const own = new Set((await store.readThreads(task.id)).threads.filter((t) => !t.movedTo).map((t) => t.id));
  // A decision a merge line carried (`rides`) is the merge's, written with it or told with it (reply-card-merged.ts writeMerges).
  const foreign = cards.filter((c) => !own.has(c.thread) && !c.rides);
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
  const taken = new Set<CardTag>();
  for (const c of foreign) {
    const hit = holders.get(c.thread);
    if (!hit) continue;
    taken.add(c);
    const { node, thread: t } = hit;
    if (opts.outrun) { refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}, and this turn's end was read after a newer one: its line was not written there; give it again in your next reply if it still stands`, false)); continue; }
    const no = belowRefusal(t, c, node, now);
    if (no?.kind === 'quiet') continue;
    if (no?.kind === 'closed') { refuse(refusal.gone(c, no.why, true, no.standing)); continue; }
    if (no?.kind === 'needs') { refuse(refusal.gone(c, no.why, false)); continue; }
    if (no?.kind === 'waits') { refuse({ kind: 'waits', key: `waits:${c.thread}`, reason: no.why, thread: c.thread } as LineRefusal); continue; }
    if (no) refuse({ kind: 'unread', key: `tldr:${c.thread}`, reason: no.why, thread: c.thread } as LineRefusal);
    const line = no?.kind === 'tldr' ? (({ latest: _l, ...rest }) => rest as CardTag)(c) : c;
    // Each write is this task's, as its thread_update on that thread would be, and its turn wrote it.
    try {
      const hisWords = c.words ? await elsewhere.hisWordsOn(task.id, c.words) : undefined;
      if (c.merge) {
        const file = await store.readThreads(node);
        const intoId = threadIdNow(file, c.merge);
        if (!file.threads.some((x) => x.id === intoId && !movedAway(x))) throw new Error(elsewhere.mergeApartWords(t.id, node, c.merge));
        await writtenByTurn(mark, () => store.mergeThread(node, t.id, intoId, by, { ...(c.words ? { userWords: c.words } : {}), ...(hisWords ? { hisWords } : {}) }));
        await tellHolder(node, task.id, t, undefined, intoId);
      } else if (closesNow(c)) {
        const after = await writtenByTurn(mark, () => store.patchThread(node, t.id, { close: 'acked', user_words: c.words, ...(c.summary?.trim() ? { reply: c.summary } : {}) }, by, source, hisWords ? { hisWords } : {}));
        await tellHolder(node, task.id, t, after);
      } else {
        const patch = belowPatchOn(t, line, now);
        if (!patch || !Object.keys(patch).length) continue;
        const after = await writtenByTurn(mark, () => store.patchThread(node, t.id, patch, by, source, { author: true }));
        await tellHolder(node, task.id, t, after);
      }
    } catch (err) {
      if (c.merge) refuse(refusal.merge(c, err));
      else if (closesNow(c)) refuse(refusal.close(c, err));
      else refuse(refusal.gone(c, `${c.thread} is on the Threads of ${node}; your line was not written there: ${err instanceof Error ? err.message : String(err)}`, false));
    }
  }
  return taken.size ? cards.filter((c) => !taken.has(c)) : cards;
}

/**
 * What the Stop check reads of a line for another node's thread, judged as the turn's end writes it:
 * null when it goes to the turn's end (written there, or nothing to write), else the refusal it is held
 * or named for. A close or merge on his words is tried on a copy of the holder's file with his words
 * carried in from this task's own Threads (threads-model.ts withHisWordsFrom), so a close the store
 * would refuse is held now, as the holder's own close is (applyCloseCard). Reads only.
 */
type StopVerdict = { there: { node: string; thread: OrgThread }; no: Awaited<ReturnType<typeof belowAtStop>> };

/**
 * The Stop check's judge of the turn's lines for threads `file` does not hold: their holders found in
 * one pass (thread-elsewhere.ts holdersOf), then each line judged as the turn's end writes it
 * (belowAtStop); null for a line no node holds, and for a decision a merge line carried (`rides`),
 * which the Stop check reads as before (reply-card-stop.ts).
 */
export async function judgeAtStop(taskId: string, file: ThreadsFile, cards: CardTag[], nowMs: number): Promise<(c: CardTag) => Promise<StopVerdict | null>> {
  const foreign = [...new Set(cards.filter((c) => !c.rides && notOpenReason(file, c.thread) && !file.threads.some((t) => t.id === c.thread && !t.movedTo)).map((c) => c.thread))];
  const holders = foreign.length ? await (await import('./thread-elsewhere.js')).holdersOf(taskId, foreign) : new Map<string, { node: string; thread: OrgThread } | null>();
  return async (c) => {
    const there = c.rides ? undefined : holders.get(c.thread);
    return there ? { there, no: await belowAtStop(taskId, there, c, nowMs) } : null;
  };
}

export async function belowAtStop(taskId: string, there: { node: string; thread: OrgThread }, c: CardTag, nowMs: number): Promise<Exclude<BelowRefusal, { kind: 'quiet' }> | { kind: 'close' | 'merge'; why: string } | null> {
  if (mergeLineRefused(c)) return { kind: 'merge', why: mergeLineRefusal(c.thread, c.merge!) };
  const no = belowRefusal(there.thread, c, there.node, nowMs);
  if (no?.kind === 'quiet') return null;
  if (no || (!closesNow(c) && !c.merge)) return no;
  const [model, store, { hisWordsOn }] = await Promise.all([import('./threads-model.js'), import('./threads-store.js'), import('./thread-elsewhere.js')]);
  const by = `task:${taskId}` as const;
  const at = new Date(nowMs).toISOString();
  const his = c.words ? await hisWordsOn(taskId, c.words) : undefined;
  let file = await store.readThreads(there.node);
  const id = there.thread.id;
  try {
    if (c.merge) {
      if (his && c.words) file = model.withHisWordsFrom(file, id, c.words, his);
      const intoId = threadIdNow(file, c.merge);
      if (!file.threads.some((x) => x.id === intoId && !movedAway(x))) return { kind: 'merge', why: (await import('./thread-elsewhere.js')).mergeApartWords(id, there.node, c.merge) };
      model.mergeThreads(file, id, intoId, by, at, c.words ? { userWords: c.words } : {});
    } else {
      if (his) file = model.withHisWordsFrom(file, id, c.words, his);
      model.updateThread(file, id, { close: 'acked', user_words: c.words, ...(c.summary?.trim() ? { reply: c.summary } : {}) }, by, at);
    }
    return null;
  } catch (err) {
    return { kind: c.merge ? 'merge' : 'close', why: err instanceof Error ? err.message : String(err) };
  }
}
