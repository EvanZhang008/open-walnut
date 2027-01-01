/**
 * A card he looks at that leaves the list by another's write stays in its place, greyed, with one line of
 * what happened (threads_ack_stays): closed, merged, moved to another task, snoozed, or no longer his to
 * answer here. One rule for every way out (2026-12-23, QA: a close stayed so, while a move or a snooze by
 * another task took the card at once and the next one came under his pointer, so his press landed on it).
 *
 * It is one more stay of the list's greyed set (ack-stay.ts), so it leaves as a card of his own
 * Acknowledge does: a minute of its own (ACK_STAY_MS), which touches no other card's (review 1 of 2026-12-10: a sweep or
 * tasks completing every few minutes kept his acknowledged cards greyed for ever). Only a card he could see stays: drawn for him to read in the last read (open in the
 * List, its row in the Tree: useAckStay.tsx useCardOpen), not snoozed, not in a folded group. His own act stays by its own press, and a card still open for him in this list
 * (moved to a task below, its state changed among what waits on him) has not left it; one that waited on him
 * and, by another's write, waits on him no more (the node took its ask back and works on) has left what he
 * reads, so it stays too (2026-12-24: such a card went at the node's write, on a hidden page with no line
 * left, and the next card came up into its place). The card is drawn as it stood before, in
 * the group it left; its state word is the one it has now (Merged or Moved for one that lives on elsewhere), and one key takes it back or goes there.
 *
 * When the stay ends the cards leave in one read, so each leaves its "Moved to Done" line and more
 * than MOVES_FOLD_OVER of them fold to one (thread-moves.ts). Reopen or Unsnooze takes the stay away: the
 * row back is news on it (settleStays), and the card is drawn live where its state puts it. Pure.
 */
import { wentWord } from './went-word';
import { FOR_HIM_GROUPS, closedAsFinished, doneGroupShown, groupLabel, threadGroupOf, threadsForHim, type WorkingTasks } from '@open-walnut/thread-groups';
import { snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { ACK_STAY_MS, placeOnly, pressKey, readBase, rowOf, takenBy, type AckStays } from './ack-stay';
import { withPress } from './ack-stay-ends';
import { closedReason, whoDid, type Writers } from './closed-reason';
import { STATUS_LOOK, cardHeadStatus, threadStatusOf, type ServedStatus5 } from './conversation-status';
import { NO_LONGER_ASKED, takenBackWhy } from './decision-ended';
import { backAt } from './OrgThreadSnooze';
import { CLOSED_WORD, GONE_SHORT, GONE_WORD, MERGED_SHORT, MOVED_SHORT, MOVED_WORD, REOPEN_WORD, SHOW_WORD, SNOOZED_WORD, UNSNOOZE_WORD } from './stay-words';

/**
 * The cards another's write took out of the list between two reads of it (`was`, `now`), each as [the row
 * before, the row now]. The first read of a list (`was` null) brings none: he never saw them open. Only one
 * he could see then: not snoozed, and `seen` by the list (drawn for him to read: open in the List or its row in the Tree, never in a folded group:
 * OrgThreads.tsx). A thread of a task below that the list holds no more has no row to say why: the row
 * before stands for it till its own read is in (stay-row-read.ts), which may say it was his own act (ack-stay.ts hisDoing).
 * A card still open that waited on him in `was` (threadsForHim: Needs you) and by another's write waits on
 * him no more is taken too: no clock, no hidden page and no motion decides it, only the two reads. Pure.
 */
export function goneBetween(was: readonly OrgThread[] | null, now: readonly OrgThread[] | null, seen: (t: OrgThread) => boolean = () => true, at: number = Date.now()): Array<readonly [OrgThread, OrgThread]> {
  if (!was || !now) return [];
  const out: Array<readonly [OrgThread, OrgThread]> = [];
  // What waited on him then and what does now, read only when a card still open changed by another's write.
  let his: { was: ReadonlySet<OrgThread>; now: ReadonlySet<OrgThread> } | null = null;
  const leftHim = (prev: OrgThread, t: OrgThread): boolean => {
    his ??= { was: new Set(threadsForHim(was, at)), now: new Set(threadsForHim(now, at)) };
    return his.was.has(prev) && !his.now.has(t);
  };
  for (const prev of was) {
    if (prev.closed || snoozedNow(prev, at)) continue;
    const t = rowOf(now, prev);
    // `seen` last, of a row that left alone: it may look over the whole page.
    if (!t) { if (prev.owner && !prev.left && seen(prev)) out.push([prev, prev]); continue; }
    const by = takenBy(t, at);
    if (by !== undefined) { if (by !== 'human' && seen(prev)) out.push([prev, t]); continue; }
    // Never his own doing: his reply is his write, and his Acknowledge (here or on another device) stamps the row.
    if (t !== prev && t.updatedAt !== prev.updatedAt && t.by !== 'human' && t.ackedAt === prev.ackedAt && leftHim(prev, t) && seen(prev)) out.push([prev, t]);
  }
  return out;
}

/**
 * Each card of `cards` greyed whole in its place, drawn as it stood before (`row`), its row now kept
 * (`gone`), for a minute from `now`. A card already
 * greyed keeps that stay; one held for its place alone (news ended its grey: placeOnly) is live, so it greys
 * again: closed again by a task that had reopened it, or his Reopen refused. `m` itself with none to add. Pure.
 */
export function stayGone(m: AckStays, cards: ReadonlyArray<readonly [OrgThread, OrgThread]>, now: number): AckStays {
  const add = cards.filter(([, t]) => { const s = m.stays.get(t.id); return !s || (placeOnly(s) && !s.undoOut); });
  if (!add.length) return m;
  const stays = new Map(m.stays);
  let { presses } = m;
  const deadline = now + ACK_STAY_MS;
  for (const [row, gone] of add) {
    stays.set(gone.id, { row, base: readBase(gone), filed: false, done: !!gone.closed, whole: true, boxes: new Set(), gone });
    presses = withPress(presses, pressKey(gone.id), deadline);
  }
  return { stays, deadline: Math.max(deadline, m.deadline ?? 0), presses };
}

/**
 * The own read of a card that left the list (`read`), as the task it stood on has it now: moved to another task, it is read where it
 * lives, open and with its keys, and is no card of this list any more. Drawn from that row, the card said it was gone, a second later
 * asked him again, and stood there with live choices till he left the page (2026-12-29). So it reads as the pointer the move left. Pure.
 */
export function asLeftHere(held: OrgThread, read: OrgThread): OrgThread {
  const to = read.owner, by = read.movedFrom?.by ?? read.by;
  if (read.closed || !to || !held.owner || to.task_id === held.owner.task_id) return read;
  const at = read.movedFrom?.at ?? read.updatedAt;
  return { ...read, owner: held.owner, closed: { how: 'dropped', at, by }, movedTo: { task: to.task_id, title: to.title, at, by } } as OrgThread;
}

/** Closed where it is: neither merged into another thread nor moved to another task. Pure. */
export const closedHere = (t: OrgThread): boolean => !!t.closed && !t.mergedInto && !t.movedTo;

/** The group a closed card is drawn in: Done for one closed as finished, Closed for any other, or while Done is not drawn (thread-groups.ts groupOf). */
export const goneGroup = (t: OrgThread): 'finished' | 'done' => (closedAsFinished(t) && doneGroupShown() ? 'finished' : 'done');

/** How the list that holds the card groups it: the tasks he reads as Working now and the node that may back its own threads (OrgThreads.tsx `working`, `backing`). */
export interface ListGroups { working?: WorkingTasks; node?: string }

/**
 * The group a card still open that waits on him no more is drawn in now, read as its list reads it (`by`: a
 * thread with tasks that says working is in Waiting while neither a task of it nor its node works); null where
 * its row does not say it went anywhere (closed, snoozed, still his). Pure.
 */
export function movedGroup(t: OrgThread, now: number, by: ListGroups): ReturnType<typeof threadGroupOf> | null {
  if (t.closed || snoozedNow(t, now)) return null;
  const g = threadGroupOf(t, false, now, by.working, by.node);
  return FOR_HIM_GROUPS.includes(g) ? null : g;
}

/** A reason as a sentence, for the words after it. */
const ended = (why: string): string => `${why}${/[.!?\u2026]$/.test(why) ? '' : '.'}`;

/**
 * What a card that left the list says: "Closed by Garden lead: <reason>. Moved to Done", "Moved to Seeds by Garden lead",
 * "Snoozed until <time> by Garden lead", "Moved to Working by Garden lead", "No longer asked: <reason>. Moved to Done by Garden lead". `row`: the card as it stood (the stay's row);
 * the same row as `t` means nothing says where it went; `by`: how its list groups it, so the group named is the one
 * the card is drawn in after the stay. Pure but for the Done switch.
 */
export function goneWords(t: OrgThread, w: Writers, now: number, row?: OrgThread, by: ListGroups = {}): string {
  if (closedHere(t)) {
    const why = closedReason(t, w);
    return `${ended(why)} ${MOVED_WORD} ${groupLabel(goneGroup(t))}`;
  }
  // A merge names who made it already, and the task that took the thread itself is named once.
  if (t.closed) return t.mergedInto || t.movedTo!.by === `task:${t.movedTo!.task}` ? closedReason(t, w) : `${closedReason(t, w)} by ${whoDid(t.movedTo!.by, w)}`;
  if (snoozedNow(t, now)) return `${SNOOZED_WORD} until ${backAt(t.snoozed!.until, now)} by ${whoDid(t.snoozed!.by, w)}`;
  const to = row && row !== t ? movedGroup(t, now, by) : null;
  const why = to ? takenBackWhy(row!, t) : undefined;
  return to ? `${why ? `${NO_LONGER_ASKED}: ${ended(why)} ` : ''}${MOVED_WORD} ${groupLabel(to)} by ${whoDid(t.by, w)}` : GONE_WORD;
}

/**
 * The same in one word, for a row with one line and no room for the sentence (a narrow row of the Tree: its greyed row
 * is as tall as it was, so nothing under it moves): "Closed", "Merged", "Moved", "Snoozed". Never who, why or where. Pure.
 */
export function goneShort(t: OrgThread, now: number, row?: OrgThread, by: ListGroups = {}): string {
  if (closedHere(t)) return CLOSED_WORD;
  if (t.closed) return t.mergedInto ? MERGED_SHORT : MOVED_SHORT;
  if (snoozedNow(t, now)) return SNOOZED_WORD;
  return row && row !== t && movedGroup(t, now, by) ? MOVED_SHORT : GONE_SHORT;
}

/**
 * The state word a card that left the list has now (`t`, its row now; `row`, as it stood), as its head says it: the
 * status every card's head says (cardHeadStatus: a closed one is Done whatever it left unread), or its group's word
 * where none is served. One merged or moved says that (wentWord: its line says where). None while no
 * row says where it is. Pure but for the Done switch.
 */
export function goneState(row: OrgThread, t: OrgThread & ServedStatus5, now: number): string {
  if (t === row) return '';
  const went = wentWord(t);
  if (went) return went;
  const status = threadStatusOf(t, []);
  if (status) return STATUS_LOOK[cardHeadStatus({ status }, { closed: !!t.closed })].word;
  return t.closed ? groupLabel(goneGroup(t)) : snoozedNow(t, now) ? groupLabel('waiting') : '';
}

/** The one key beside those words: a write that takes the card back (Reopen, Unsnooze), or the thread as it lives on (Show: `task`, none on the list's own node). Null where neither holds. Pure. */
export function goneKey(t: OrgThread, now: number): { word: string; back: OrgThreadPatch } | { word: string; to: { task?: string; id: string } } | null {
  if (t.mergedInto) return { word: SHOW_WORD, to: { id: t.mergedInto.id, ...(t.mergedInto.task ? { task: t.mergedInto.task } : {}) } };
  if (t.movedTo) return { word: SHOW_WORD, to: { id: t.movedTo.merged ?? t.id, task: t.movedTo.task } };
  if (t.closed) return { word: REOPEN_WORD, back: { reopen: true } };
  return snoozedNow(t, now) ? { word: UNSNOOZE_WORD, back: { snooze: '' } } : null;
}
