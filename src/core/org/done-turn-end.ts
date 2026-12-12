/**
 * A Done check verdict of `handed` that came after the turn's end stopped waiting for it (done-read.ts
 * doneVerdictsFirst, at most DONE_TURN_WAIT_MS): the line was written as given, so its words and the
 * state it wrote come off the card again, back to what the card held before that line (review r1 of
 * the holding-words fix, B1; the task owner, 2026-12-12: the verdict wins, and the wait stays inside
 * the card write queue's hold). Only while the card still holds exactly what that line wrote: a later
 * write (his word, another turn's line, a thread_update) stands. His message's filed answer is the
 * answers job's own (reply-part-answers.ts) and is not taken back here.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { doneReadKind, type LineLike, type ThreadLike } from './done-has-result.js';

/** The fields of a card a state line writes: its description, who wrote it and when, and its state. */
const UNDO_FIELDS = ['state', 'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'lineState', 'lineReplyAt', 'doneAt'] as const;
type UndoField = (typeof UNDO_FIELDS)[number];
type Fields = Partial<Record<UndoField, unknown>>;

/** What one line wrote on a card: the fields before and after it, only those it changed. */
export interface LateUndo { before: Fields; after: Fields }

const pick = (t: OrgThread): Fields => Object.fromEntries(UNDO_FIELDS.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The undo of each of `late`'s threads that the write moved into answered or gave a new
 * description: from the file before the write and after it. Pure.
 */
export function lateUndos(late: ReadonlySet<string>, before: ThreadsFile, after: ThreadsFile): Map<string, LateUndo> {
  const out = new Map<string, LateUndo>();
  for (const id of late) {
    const b = before.threads.find((t) => t.id === id), a = after.threads.find((t) => t.id === id);
    if (!b || !a || a.closed || a.movedTo) continue;
    const pb = pick(b), pa = pick(a);
    const changed = UNDO_FIELDS.filter((k) => !same(pb[k], pa[k]));
    // Only a line that made the card read answered by its words: a new description, or a move into answered.
    if (!changed.includes('reply') && !(changed.includes('state') && a.state === 'answered')) continue;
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
 * (done-read.ts tellDoneLate). Answers the threads whose verdict the Stop check sent back and the
 * session heard (toldAtStop): their nothing_to_read is not told again.
 */
export async function writeUnderDoneCheck(x: { taskId: string; sessionId: string; threads: readonly ThreadLike[]; lines: readonly LineLike[]; turnEnd: string; byMs?: number; write: (held: Set<string>) => Promise<void> }): Promise<Set<string>> {
  const { doneVerdictsFirst, tellDoneLate, toldAtStop } = await import('./done-read.js');
  const { readThreads } = await import('./threads-store.js');
  const late = await doneVerdictsFirst(x.taskId, x.sessionId, x.threads, x.lines, x.byMs);
  const told = toldAtStop(x.taskId, x.sessionId, x.lines);
  const before = late.size ? await readThreads(x.taskId) : undefined;
  const held = new Set<string>();
  await x.write(held);
  const undo = before ? lateUndos(late, before, await readThreads(x.taskId)) : undefined;
  tellDoneLate({ taskId: x.taskId, sessionId: x.sessionId, threads: x.threads, lines: x.lines, turnEnd: x.turnEnd, held, ...(undo?.size ? { undo } : {}) });
  return told;
}

/** A card line's words as the Done check read them (the reply's part, else its summary) were read `handed`. Pure but for the reads kept. */
export function doneHeldLine(taskId: string, threadId: string, words: string | undefined): boolean {
  return !!words?.trim() && doneReadKind(taskId, threadId, words) === 'handed';
}
