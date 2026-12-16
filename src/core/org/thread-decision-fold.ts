/**
 * A new decision on a card's matter shows as one card (experiment threads_decision_one_card,
 * 2026-12-01). In real use a node's card had asked him a decision; he wrote in it, and the node
 * answered him and, in the same reply, asked another decision about the same matter. A decision is
 * never written over (thread-return.ts returnLack 'new'), so the new one opened as its own card
 * naming the old in `supersedes`, and the old card kept his answer (state answered): two cards with
 * one title stood for four hours, until he decided and the node merged them by hand.
 *
 * With the switch on, the store's open of a decision that names such a card in `supersedes`
 * (threads-store.ts openNodeThread, the one door both the card line's decision="new" and the
 * thread_create op pass) folds it, in that same locked write (foldSuperseded):
 *   - the answer he has not reacted to goes under the new question on the new card
 *     (thread-one-matter.ts withEarlier);
 *   - the old card goes pending (out of his sight), keeping his messages and their answers, never
 *     merged onto the decision that waits on him (thread-one-matter.ts joinRefusal); it carries the
 *     join into the decision (`joinAfter`), made by the first write after which the decision no
 *     longer waits (thread-join-due.ts joinsDue). Only with threads_join_later on: without it
 *     nothing folds. A folded card takes part in no other merge (thread-fold-mark.ts
 *     foldedMergeRefusal, in threads-model.ts mergeThreads).
 * Only a card that holds nothing else of his folds: the node's own, answered and in his sight, its
 * answer the one thing he has not seen (no word of his unanswered, no watch, letter, Board choice or
 * task's ask on it, and every answer under it covered by its summary), and only when the new card
 * shows that answer whole once written.
 *
 * Every write of the node's threads then keeps the fold honest (foldsKept, run by threads-store.ts
 * mutateThreads whatever the switch says; off, every folded card still pending comes back): while the decision waits on him and its card still shows the answer, nothing
 * moves; once he wrote on it (his answer, his Follow up) he has read the card, and the mark goes;
 * when the decision card closes, is gone, leaves needs without a word of his, or no longer shows the
 * answer (the node rewrote or replaced it), the old card comes back into his sight as it was
 * (answered). A card out of the state the fold left (his Follow up on it, the node's write, a close
 * or merge) loses the mark. So nothing he has not seen stays out of his sight.
 *
 * Pure, but for the switches (experimental-cache.ts, set by the status sync).
 */
import { movedAway, threadIdNow, THREAD_REPLY_MAX, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { exchangesOf, shownToHim, supersededBySummary } from './thread-view.js';
import { heldWhy } from './thread-ended.js';
import { writerTask } from './thread-supersede.js';
import { decisionOneCardKnown, decisionOneCardNow, joinLaterNow, withEarlierOf, withoutEarlier } from './thread-one-matter.js';
import { heldResult } from './thread-words-over.js';

/** One card folded under a new decision. */
export interface Folded { from: string; into: string }

/** How a fold ended: `back` in his sight (with why), `seen` (he wrote on the decision card), `ended` (the card left the fold's state). */
export interface FoldEnd { from: string; into: string; how: 'back' | 'seen' | 'ended'; reason?: FoldBackWhy }
export type FoldBackWhy = 'target_gone' | 'target_closed' | 'target_left_needs' | 'answer_gone' | 'switch_off';

const here = (t: OrgThread): boolean => !t.closed && !movedAway(t) && !mergedAway(t);
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * `reply` shows `earlier` whole, whitespace aside. Whole, not its start: an answer withEarlier had to
 * cut (longer than EARLIER_MAX) would leave its end only on the card out of his sight. Pure.
 */
export function holdsEarlier(reply: string | undefined, earlier: string): boolean {
  const words = flat(earlier);
  return !!words && flat(reply ?? '').includes(words);
}

/**
 * The answer on `t` to keep under the new decision when `t` folds, or null when it does not fold.
 * It folds only when it is the node's own (the writer `task:<node>`, its own post or his request),
 * open, answered and in his sight, with nothing else of his on it (heldWhy), no remembered join or
 * earlier note of its own, and no answer under it that its summary does not cover. Pure.
 */
export function foldable(t: OrgThread, node: string, by: ThreadWriter, nowMs: number): string | null {
  if (writerTask(by) !== node || !here(t) || t.state !== 'answered' || t.joinAfter) return null;
  if (t.opener && t.opener.by !== by) return null;
  if (!shownToHim(t, undefined, nowMs) || heldWhy(t, nowMs)) return null;
  // A card a status line's words went above a result he has not read folds with that result (heldResult), never those words.
  const held = heldResult(t);
  const reply = (held ?? t.reply ?? '').trim();
  if (!reply || (!held && withoutEarlier(reply) !== reply)) return null;
  if (exchangesOf(t).some((x) => (x.answer || x.opener) && !x.known && !supersededBySummary(t, x))) return null;
  return reply;
}

/**
 * `file` (in which `openedId` was just opened) with the first card `supersedes` names that folds
 * folded under it: the new card's summary keeps that card's answer under the question, and that
 * card goes pending with its mark (and, with threads_join_later, the join into the new card). The
 * file as it is when the switch is off, the new card does not wait on him or has no summary of its
 * own, or nothing folds. Pure but for the switches.
 */
export function foldSuperseded(file: ThreadsFile, openedId: string, supersedes: readonly string[] | undefined, by: ThreadWriter, at: string): { file: ThreadsFile; folded: Folded | null } {
  const none = { file, folded: null };
  // Only with threads_join_later on too: without the join the old card would stay out of his sight
  // for good after he decides (his messages there never reach the kept card). Off: two cards, as today.
  if (!decisionOneCardKnown() || !decisionOneCardNow() || !joinLaterNow() || !supersedes?.length) return none;
  const opened = file.threads.find((t) => t.id === openedId);
  const main = (opened?.reply ?? '').trim();
  if (!opened || opened.closed || opened.state !== 'needs' || !main || withoutEarlier(main) !== main) return none;
  const nowMs = Date.parse(at);
  for (const named of supersedes) {
    const id = threadIdNow(file, named);
    const t = file.threads.find((x) => x.id === id);
    if (!t || t.id === openedId) continue;
    const earlier = foldable(t, file.taskId, by, nowMs);
    if (!earlier) continue;
    const reply = withEarlierOf(main, t, earlier, THREAD_REPLY_MAX);
    // The new card must show it, or the fold would hide what he has not seen: two cards, as before.
    if (!holdsEarlier(reply, earlier)) continue;
    const old: OrgThread = { ...t, state: 'pending', updatedAt: at, by, foldedUnder: { into: openedId, at }, joinAfter: { into: openedId, at, by, asked: true } };
    const kept: OrgThread = { ...opened, reply };
    return { file: { ...file, threads: file.threads.map((x) => (x.id === id ? old : x.id === openedId ? kept : x)) }, folded: { from: id, into: openedId } };
  }
  return none;
}

/** Why a folded card comes back into his sight now, or null while its decision card still shows its answer. Pure. */
function backWhy(file: ThreadsFile, t: OrgThread, intoId: string): FoldBackWhy | null {
  const into = file.threads.find((x) => x.id === intoId);
  if (!into || intoId === t.id || movedAway(into) || mergedAway(into)) return 'target_gone';
  if (into.closed) return 'target_closed';
  if (into.state !== 'needs') return 'target_left_needs';
  return holdsEarlier(into.reply, heldResult(t) ?? t.reply ?? '') ? null : 'answer_gone';
}

/**
 * The folds of `file` checked after a write (the store's every write, whatever the switch says):
 * each folded card stays out of sight, loses its mark (he wrote on the decision card since; it left
 * the fold's state) or comes back into his sight as answered. `on` false (the switch read off):
 * every folded card still pending comes back (`switch_off`), without the join the fold remembered
 * into its decision card (a join remembered for another reason stays), so off is today's two cards
 * and no answer is stranded out of his sight. Null when no card carries a mark (one scan). Pure.
 */
export function foldsKept(file: ThreadsFile, at: string, on = true): { file: ThreadsFile; ended: FoldEnd[] } | null {
  if (!file.threads.some((t) => t.foldedUnder)) return null;
  const ended: FoldEnd[] = [];
  const threads = file.threads.map((t) => {
    const mark = t.foldedUnder;
    if (!mark) return t;
    const { foldedUnder: _f, ...rest } = t;
    const intoId = threadIdNow(file, mark.into);
    const end = (how: FoldEnd['how'], reason?: FoldBackWhy): OrgThread => {
      ended.push({ from: t.id, into: intoId, how, ...(reason ? { reason } : {}) });
      return how === 'back' ? { ...rest, state: 'answered', updatedAt: at } : rest;
    };
    if (!here(t) || t.state !== 'pending') return end('ended');
    if (!on) {
      ended.push({ from: t.id, into: intoId, how: 'back', reason: 'switch_off' });
      // The join the fold wrote (into its decision card), never one remembered for another reason.
      const { joinAfter, ...plain } = rest;
      const fold = !!joinAfter && threadIdNow(file, joinAfter.into) === intoId;
      return { ...(fold ? plain : rest), state: 'answered', updatedAt: at } as OrgThread;
    }
    // His answer or Follow up on the decision card: he read the card that showed it.
    const into = file.threads.find((x) => x.id === intoId);
    if (into && intoId !== t.id && into.messages.some((m) => m.at > mark.at)) return end('seen');
    const why = backWhy(file, t, intoId);
    return why ? end('back', why) : t;
  });
  return ended.length ? { file: { ...file, threads }, ended } : null;
}

/**
 * `mutate` as the store's every write runs it: the folds checked on its result, in the same write
 * (foldsKept, `on` the switch). `on` null: the switch not read from a real config yet in this
 * process (the first moments after a start, or a config that stays unreadable): no fold is undone
 * for the switch, but the rules that keep his sight whole still run, so a folded card whose
 * decision card closed or stopped showing its answer comes back at once. Each run says what ended
 * in `out`, reset first. Pure.
 */
export function withFoldsKept<R>(mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }, out: { ended: FoldEnd[] }, on: boolean | null): (cur: ThreadsFile) => { file: ThreadsFile; out: R } {
  return (cur) => {
    out.ended = [];
    const res = mutate(cur);
    // Unknown reads as on here: only a switch read off undoes a fold (switch_off).
    const kept = foldsKept(res.file, new Date().toISOString(), on ?? true);
    if (!kept) return res;
    out.ended = kept.ended;
    return { file: kept.file, out: res.out };
  };
}
