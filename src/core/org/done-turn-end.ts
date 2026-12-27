/**
 * A Done check verdict of `handed` that came after the turn's end stopped waiting for it (done-read.ts
 * doneVerdictsFirst, at most DONE_TURN_WAIT_MS): the line was written as given, so its words and the
 * state it wrote come off the card again, back to what the card held before that line (review r1 of
 * the held-line fix, B1; the task owner, 2026-12-12: the verdict wins, and the wait stays inside
 * the card write queue's hold). Only while the card still holds exactly what that line wrote: a later
 * write (his word, another turn's line, a thread_update) stands, and one beside the line's own write
 * (review r2, m3) is never in the undo. His message's filed answer is the answers job's own
 * (reply-part-answers.ts) and is not taken back here.
 */
import type { OrgThread } from './threads-model.js';
import type { CardTag } from '../../lib/card-tag.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { doneLines } from './reply-part.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { doneLineKey, doneReadKind, type LineLike, type ThreadLike } from './done-has-result.js';

/** The fields of a card a state line writes: its description, who wrote it and when, its state, and what setReply cleared with new words (the latest line, words over). */
const UNDO_FIELDS = ['state', 'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'reportSaid', 'lineState', 'lineReplyAt', 'doneAt', 'latest', 'latest_at', 'latestSaid', 'wordsOver'] as const;
type UndoField = (typeof UNDO_FIELDS)[number];
type Fields = Partial<Record<UndoField, unknown>>;

/** What one line wrote on a card: the fields before and after it, only those it changed. */
export interface LateUndo { before: Fields; after: Fields }

const pick = (t: OrgThread): Fields => Object.fromEntries(UNDO_FIELDS.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** One line's own write on a card: the thread just before it and just after it (threads-store.ts OwnWritesOut.made). */
export type LineMade = ReadonlyMap<string, { before: OrgThread; after: OrgThread }>;

/**
 * The undo of each of `late`'s threads that its line moved into answered or gave a new description:
 * from that line's own write (`made`, the thread just before and just after it, under the lock), never
 * from reads around the whole turn's write, so a write of his or a merge beside it stays (review r2 of
 * the held-line fix, m3). Pure.
 */
export function lateUndos(late: ReadonlySet<string>, made: LineMade): Map<string, LateUndo> {
  const out = new Map<string, LateUndo>();
  for (const id of late) {
    const m = made.get(id);
    if (!m || m.after.closed || m.after.movedTo) continue;
    const pb = pick(m.before), pa = pick(m.after);
    const changed = UNDO_FIELDS.filter((k) => !same(pb[k], pa[k]));
    // Only a line that made the card read answered by its words: a new description, or a move into answered.
    if (!changed.includes('reply') && !(changed.includes('state') && m.after.state === 'answered')) continue;
    out.set(id, { before: Object.fromEntries(changed.map((k) => [k, pb[k]])), after: Object.fromEntries(changed.map((k) => [k, pa[k]])) });
  }
  return out;
}

/** Take one line's write off its card again, while the card still holds it. True when it did. Never throws. */
export async function undoLate(taskId: string, threadId: string, undo: LateUndo): Promise<boolean> {
  try {
    const { writeThreadsFor } = await import('./threads-store.js');
    return await writeThreadsFor(taskId, (cur) => {
      const t = cur.threads.find((x) => x.id === threadId);
      const keys = Object.keys(undo.after) as UndoField[];
      if (!t || t.closed || t.movedTo || !keys.every((k) => same((t as unknown as Record<string, unknown>)[k], undo.after[k]))) return { file: cur, out: false };
      const back = { ...t } as unknown as Record<string, unknown>;
      for (const k of keys) { if (undo.before[k] === undefined) delete back[k]; else back[k] = undo.before[k]; }
      return { file: { ...cur, threads: cur.threads.map((x) => (x.id === threadId ? back as unknown as OrgThread : x)) }, out: true, changed: { kind: 'updated', threadId } };
    });
  } catch {
    return false;
  }
}

/**
 * The turn's end's write of its card lines under the Done check (reply-card.ts applyReplyCards): the
 * verdicts in by `byMs` are known to `write` (cardLines doneHeld; it fills `held` with the threads it
 * held), the rest are written as given and undone by a late `handed`; then the reads are told
 * (done-read.ts tellDoneLate). Answers the threads whose late verdict was told before for the very line
 * (toldLateOf): their nothing_to_read is not told again.
 */
export async function writeUnderDoneCheck(x: { taskId: string; sessionId: string; threads: readonly ThreadLike[]; lines: readonly LineLike[]; turnEnd: string; byMs?: number; write: (held: Set<string>, made: Map<string, { before: OrgThread; after: OrgThread }> | undefined) => Promise<void> }): Promise<Set<string>> {
  const { doneVerdictsFirst, tellDoneLate, toldLateOf } = await import('./done-read.js');
  const late = await doneVerdictsFirst(x.taskId, x.sessionId, x.threads, x.lines, x.byMs);
  const told = toldLateOf(x.taskId, x.sessionId, x.lines);
  // Each line's own write, kept only when a verdict is still out (its undo is built from it).
  const made = late.size ? new Map<string, { before: OrgThread; after: OrgThread }>() : undefined;
  const held = new Set<string>();
  await x.write(held, made);
  const undo = made ? lateUndos(late, made) : undefined;
  tellDoneLate({ taskId: x.taskId, sessionId: x.sessionId, threads: x.threads, lines: x.lines, turnEnd: x.turnEnd, held, ...(undo?.size ? { undo } : {}) });
  return told;
}

/** A card line's words as the Done check read them (the reply's part, else its summary) were read `handed`. Pure but for the reads kept. */
export function doneHeldLine(taskId: string, threadId: string, words: string | undefined): boolean {
  return !!words?.trim() && doneReadKind(taskId, threadId, words) === 'handed';
}

/** The threads whose done line the Done check read as asking him something: never taken as nothing new for him. Pure but for the reads kept. */
export function doneAsksHim(taskId: string, cards: readonly CardTag[]): Set<string> {
  return new Set((replyIsCardNow() ? doneLines(cards) : cards).filter((c) => c.state === 'done' && doneReadKind(taskId, c.thread, c.summary) === 'asks').map((c) => c.thread));
}

/**
 * Every line the Done check held (cardLines doneHeld) is told once: those the write refused as
 * nothing_to_read by that, any other (it wrote what else the line gave, without its words) by its own
 * refusal here (review r2 of the held-line fix, M1: a held line told nowhere). Each once per wording
 * (the task owner, 2026-12-12): its key names the words the check read, so the same line again is not
 * told twice and a new wording is told anew.
 */
export function tellHeld(held: Set<string>, refused: LineRefusal[], taskId: string, lines: readonly Pick<CardTag, 'thread' | 'summary'>[]): void {
  for (const id of held) {
    if (refused.some((r) => r.why === 'nothing_to_read' && r.thread === id)) continue;
    const words = lines.find((c) => c.thread === id)?.summary?.trim();
    if (words) refused.push(refusal.nothing(id, words));
  }
  refused.forEach((r, i) => {
    const words = r.why === 'nothing_to_read' && r.thread && held.has(r.thread) ? lines.find((c) => c.thread === r.thread)?.summary?.trim() : undefined;
    if (words) refused[i] = { ...r, key: `${r.key}:${doneLineKey(taskId, r.thread!, words)}` };
  });
}
