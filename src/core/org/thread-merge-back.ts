/**
 * A merge taken back, as it is written (thread-unmerge.ts is the pure step): the one way every Undo of
 * a merge goes, the card's, the Organize panel's and a session's (thread-change-undo.ts).
 *
 * All or nothing. On one node it is one write under the node's lock: the file is read there, and the
 * write is held to rule 1 on it (organize/guards.ts guardWrite; the two threads change shape on
 * purpose). A thread that came from another node to be merged here goes back there: that node is asked
 * first whether it takes it, its copy goes in there, and the merge is taken back here in the same write
 * that lets the thread go (threads-store.ts moveThread `after`), so a failure leaves both nodes as they
 * were. A refusal or a failure throws and nothing is written.
 */
import { log } from '../../logging/index.js';
import { guardWrite, OrganizeGuardError } from './organize/guards.js';
import { certainAskId } from './ask-id-words.js';
import { askMarkId } from './ask-thread-mark.js';
import { repliesOn } from './thread-return.js';
import { unmergeThread, type Unmerged } from './thread-unmerge.js';
import { CHANGE_GONE, MERGE_UNDONE, noUndo, said, UNDO_MOVES } from './thread-undo-words.js';
import type { MoveEnd, OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';

/** `thread`: the thread that came back, under its own id, and `node`, where it is now; null: the kept thread holds nothing of that merge. */
export interface SplitBack { thread: OrgThread | null; messages: string[]; node: string }

/** The two ends of a thread's way back from `node` to `home`. Throws, in words for him, when `home` keeps no open Threads now. */
export async function wayHome(node: string, home: string): Promise<{ from: MoveEnd; to: MoveEnd }> {
  const [{ listTasksByIds }, { orgDisplayTitle }, { keepsThreads }] = await Promise.all([import('../task-manager.js'), import('./org-tree.js'), import('./keeps-threads.js')]);
  const tasks = await listTasksByIds([node, home]);
  const [from, to] = [tasks.find((t) => t.id === node), tasks.find((t) => t.id === home)];
  if (!from || !to || !keepsThreads(to) || to.phase === 'COMPLETE') throw noUndo(`${to ? said(orgDisplayTitle(to)) : 'The task it came from'} keeps no open Threads now, so the thread stays here.`);
  return { from: { task: node, title: orgDisplayTitle(from) }, to: { task: home, title: orgDisplayTitle(to) } };
}

/**
 * The ids of the questions a card that came back holds, as its place, as the one it was opened for, or asked on it. Its place alone
 * is not enough: between its move to the other task and its merge there, a look at that task's status takes the place off (2027-01-01:
 * the Undo then gave the question back to nobody, and it was asked nowhere).
 */
const questionsHeld = (...cards: OrgThread[]): ReadonlySet<string> =>
  new Set(cards.flatMap((t) => [t.reportAsk?.id, askMarkId(t), ...repliesOn(t).map(certainAskId)]).filter((id): id is string => !!id));

/** Take the merge of `fromId` into `intoRaw` on `node` back (the header). */
export async function splitBack(node: string, intoRaw: string, fromId: string, by: ThreadWriter, now = Date.now()): Promise<SplitBack> {
  const [store, { walnutLetterLanguage }] = await Promise.all([import('./threads-store.js'), import('../human-inbox/walnut-letters/languages.js')]);
  const lang = await walnutLetterLanguage();
  const at = new Date(now).toISOString();
  let done: Unmerged | null = null;
  const file = await store.readThreads(node);
  // What an earlier one of these sent home from here, or gave back before the kept thread moved here: the kept card may still hold its words beside others'.
  const elsewhere = (await Promise.all(file.threads.filter((t) => UNDO_MOVES.has(t.movedTo?.why ?? ''))
    .map(async (t) => (await store.readThreads(t.movedTo!.task)).threads.find((x) => x.id === t.id)))).filter((t): t is OrgThread => !!t);
  const cardsOff = file.threads.find((t) => t.id === fromId)?.mergeKept?.cardsOff ?? [];
  elsewhere.push(...(await Promise.all(cardsOff.map((c) => store.threadHolder(c.task, c.id)))).flatMap((h) => (h ? [h.thread] : [])));
  // After an earlier Undo the kept card's summary may still hold words that are on their own card again: that card, read or
  // closed by him since or not, is where they are.
  elsewhere.push(...file.threads.filter((t) => t.id !== fromId && t.id !== intoRaw && !t.mergedInto && !t.movedTo));
  const undone = (cur: ThreadsFile): Unmerged | null => {
    done = unmergeThread(cur, intoRaw, fromId, by, at, { lang });
    // What the merge, or an earlier one taken back, left open goes with it: the summary said it, and no card has to.
    const notes = done?.notes.length ? [{ reply: done.notes.join('\n\n'), messages: [] as OrgThread['messages'] } as OrgThread] : [];
    if (done) guardWrite(done.noted, done.plain, { now, reshaped: new Set([done.into, fromId]), ...(done.taken.length ? { taken: new Set(done.taken) } : {}), elsewhere: [...elsewhere, ...notes] });
    return done;
  };
  const read = undone(file);
  if (!read) return { thread: null, messages: [], node };
  let where = node;
  if (read.home) {
    const ends = await wayHome(node, read.home);
    await store.moveThread({ ...ends, threadId: fromId, by, kind: 'hand', why: MERGE_UNDONE, back: true, outOf: read.into, after: (cur) => { const r = undone(cur); if (!r) throw noUndo(CHANGE_GONE); return r.file; } });
    where = read.home;
  } else {
    await store.writeThreadsFor(node, (cur) => {
      const r = undone(cur);
      return r ? { file: r.file, out: null, changed: { kind: 'opened', threadId: fromId } } : { file: cur, out: null };
    // It only moves what the threads hold: a summary given back is no new reply (thread-requests-write.ts).
    }, { move: true });
  }
  const r = done as Unmerged | null;
  if (!r) return { thread: null, messages: [], node };
  log.task.info('org threads: a merge taken back', { taskId: node, by, into: r.into, from: fromId, messages: r.messages.length, ...(read.home ? { home: read.home } : {}) });
  // As stored: the write's own layers (its numbers, a title cleaned) are on it.
  const back = (await store.readThreads(where)).threads.find((t) => t.id === fromId) ?? r.thread;
  // A task's question its card took to the kept one asks on its own again, at once (decision-twins.ts mergeTakenBack).
  await (await import('../sessions/decision-twins.js')).mergeTakenBack(node, r.into, questionsHeld(back, r.thread));
  return { thread: back, messages: r.messages, node: where };
}

/** The sentence of a rule that refused, as the threads routes say it. */
export const undoRefusal = (err: unknown): unknown => (err instanceof OrganizeGuardError ? noUndo(err.message) : err);
