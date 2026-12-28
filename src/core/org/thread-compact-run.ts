/**
 * Compact, the write (experiment `threads_compact`; the rules are thread-compact.ts): one thread that
 * holds several replies he has not read gets one combined reply, stored as the thread's `compact`
 * record and nothing else.
 *
 *   words    the caller's: the agent that keeps the thread writes them (ops/thread-compact.ts), or the
 *            newest reply's own words stand for all of them. No model writes one here (one did until
 *            2026-12-28: it never saw the work). His press of Compact asks that agent (organize/ask.ts),
 *            and until it answers each reply stays a box of its own;
 *   write    under the node's lock, on the file as it is THEN: the parts are still exactly the unread
 *            replies the words were checked against, else the thread is skipped (`changed`). The write
 *            sets `compact` and touches no other field: no read mark, no state, no time the list
 *            sorts by, so a card neither moves nor reads newer or read.
 *
 * Undo takes the combined reply off: the replies are separate again, and what is left on the thread
 * is the record with `undone` and no words (thread-compact.ts undoneRecord), the memory of which
 * replies he wants separate. It is on the thread, so a restart keeps it. Only his own ask for that
 * one thread lets them be combined again: a write of his own (`own`), or his press, which takes the
 * memory off (forgetUndo). Every other write combines only the replies outside the ones he undid, when
 * those alone are enough, and its record keeps the undone ones beside it (`apart`): thread-compact.ts
 * compactPlanOf.
 *
 * Nothing here runs on a follower (it holds no threads), and nothing marks anything read.
 */
import { log } from '../../logging/index.js';
import { experimentCache } from '../experimental-cache.js';
import { EXPERIMENTAL_FEATURES } from '../experimental.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { sharedAnswers } from './thread-view.js';
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { COMPACT_ASKED_MIN, COMPACT_ID, compactParts, compactPlan, compactPlanOf, compactWithoutSpentUndo, compactWords, compactWordsMiss, partRef, type CompactMiss, sameParts, undoneRecord, undoneRefs, withoutCompact, type ThreadCompact } from './thread-compact.js';

/** Why a thread was left as it is: a rule (thread-compact.ts), or the run's own reasons. */
export const COMPACT_SKIPS = ['closed', 'few', 'compacted', 'changed', 'later', 'undone', 'no_thread', 'failed', 'words'] as const;
export type CompactSkip = typeof COMPACT_SKIPS[number];

const flag = experimentCache(COMPACT_ID);
const boxes = experimentCache('threads_card_boxes');
/** Threads as a whole: off, Compact is off with them, and the words say to turn Threads on. */
const threadsWhole = experimentCache('threads');

/**
 * Compact is in force: its experiment, and the card drawn as boxes with the reply as the card (the
 * parts ARE that card's boxes; a card drawn without them has no combined reply to draw). Read from
 * the config now.
 */
export async function compactOn(): Promise<boolean> {
  const [on, boxed] = await Promise.all([flag.on(), boxes.on()]);
  return on && boxed;
}

/** The switches Compact needs beside its own, in the order they are named: the boxed card, the reply as the card and what that one needs. */
export const COMPACT_NEEDS = ['threads_card_boxes'] as const;
/** A switch by its name and its config.yaml key: the parts of Threads have no row in Settings (2026-12-19). */
const switchKey = (id: string): string => `"${EXPERIMENTAL_FEATURES.find((f) => f.id === id)?.name ?? id}" (experimental.${id}: true)`;

/** Where Threads as a whole are turned on: the one row Settings keeps for them. */
export const THREADS_OFF_WHY = 'Threads are off. Turn Threads on in Settings, Experimental.';

/**
 * What is missing for Compact to be in force, in words for whoever asked (an agent: it may name
 * the key); null when it is. Threads off: turn Threads on. Threads on: Compact and the switches it
 * needs come with them, so one that is off was turned off for this Walnut; each is named by its
 * config.yaml key, never one that is already on.
 */
export async function compactOffWhy(): Promise<string | null> {
  const [whole, on, ...needs] = await Promise.all([threadsWhole.on(), flag.on(), boxes.on()]);
  if (!whole) return `Compact is off: ${THREADS_OFF_WHY}`;
  if (!on) return `Compact is off: it is turned off for this Walnut. Set ${switchKey(COMPACT_ID)} in config.yaml to turn it on.`;
  const missing = COMPACT_NEEDS.filter((_id, i) => !needs[i]).map(switchKey);
  if (!missing.length) return null;
  return `Compact needs ${missing.length === 1 ? 'one more switch' : `${missing.length} more switches`}, turned off for this Walnut: set ${missing.join(' and ')} in config.yaml.`;
}

export interface CompactRun {
  /** `at`: the `at` of the record this run wrote on the thread, which an Undo of exactly this compact names (undoCompact). */
  compacted: Array<{ thread: string; title: string; parts: number; model: boolean; at: string }>;
  /** `miss` with `words`: why a node's own combined words were refused (nothing was written; it may send them again fixed). */
  skipped: Array<{ thread: string; why: string; miss?: CompactMiss }>;
}

/**
 * Combine the unread replies of thread `id` into one. `text`: the agent's own combined words, checked
 * against the replies (compactWordsMiss: words that drop a fact of the newest reply or name one no reply
 * gave are refused, `words` with the `miss`, and nothing is written); null: the newest reply's own words.
 * `own`: his own write for this thread, the one that goes over a compact he undid; any other leaves the
 * replies he undid a box each (`undone` when nothing else is left to combine). A combined reply Walnut
 * made by itself (it did until 2026-12-26) is gone over. Never throws: a thread that cannot be written
 * is skipped.
 */
export async function compactThread(taskId: string, id: string, opts: { by: ThreadWriter; text: string | null; own?: boolean; now?: number }): Promise<CompactRun> {
  const now = opts.now ?? Date.now();
  const skip = (why: CompactSkip, miss?: CompactMiss): CompactRun => ({ compacted: [], skipped: [{ thread: id, why, ...(miss ? { miss } : {}) }] });
  try {
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    const thread = file.threads.find((t) => t.id === id);
    if (!thread) return skip('no_thread');
    const unread = compactParts(thread, sharedAnswers(file.threads), now);
    const plan = compactPlanOf(unread, withoutAutoRecord(thread), COMPACT_ASKED_MIN, !!opts.own);
    if (plan.why) {
      if (compactWithoutSpentUndo(thread, unread) !== thread.compact) await dropSpentUndo(taskId, id, now);
      return skip(plan.why);
    }
    // Words that miss are refused, not replaced by the newest reply's: the agent is told what and may send them
    // again fixed, or keep latest or apart (2026-12-17: a fallback dropped the facts the agent meant to keep).
    const given = opts.text ? withoutThreadSourceLine(opts.text).text : null;
    const miss = given === null ? null : compactWordsMiss(plan.parts, given, [thread.title]);
    if (miss) {
      log.task.info('thread compact: an agent\'s own combined words were refused', { taskId, threadId: id, why: miss.why, kinds: miss.kinds, count: miss.count });
      return skip('words', miss);
    }
    if (homeWritesStopped()) return skip('later');
    const words = compactWords(plan.parts, given, [thread.title]);
    const refs = plan.parts.map(partRef);
    const at = new Date().toISOString();
    const wrote = await store.writeThreadsFor(taskId, (cur) => {
      const t = cur.threads.find((y) => y.id === id);
      // On the file as it is now: still open, still worth combining, and the same unread replies the words were checked against.
      const again = t ? compactPlan(withoutAutoRecord(t), sharedAnswers(cur.threads), now, COMPACT_ASKED_MIN, !!opts.own) : null;
      if (!t || !again || again.why || !sameParts(again.parts.map(partRef), refs)) return { file: cur, out: false };
      const record: ThreadCompact = { text: words.text, parts: refs, at, by: opts.by, model: words.model, ...(again.apart.length ? { apart: again.apart } : {}) };
      return { file: { ...cur, threads: cur.threads.map((y) => (y.id === id ? { ...y, compact: record } : y)) }, out: true, changed: { kind: 'updated' as const, threadId: id } };
    });
    if (!wrote) return skip('changed');
    log.task.info('thread compact: replies combined', { taskId, threadId: id, by: opts.by, parts: refs.length, own: words.model });
    return { compacted: [{ thread: id, title: thread.title, parts: refs.length, model: words.model, at }], skipped: [] };
  } catch (err) {
    log.task.warn('thread compact: a thread was not combined', { taskId, threadId: id, error: err instanceof Error ? err.message : String(err) });
    return skip('failed');
  }
}

/** His press of Compact on one thread whose combined reply he had undone: the memory of that Undo goes, so its agent may combine those replies again. Nothing he sees changes. Answers when that record was written; undefined: there was none. */
export async function forgetUndo(taskId: string, threadId: string): Promise<string | undefined> {
  if (homeWritesStopped()) return undefined;
  const store = await import('./threads-store.js');
  return store.writeThreadsFor(taskId, (cur): { file: ThreadsFile; out: string | undefined; changed?: { kind: 'updated'; threadId: string } } => {
    const was = cur.threads.find((t) => t.id === threadId)?.compact;
    if (!was?.undone && !was?.apart) return { file: cur, out: undefined };
    const { apart: _apart, ...stands } = was;
    return { file: { ...cur, threads: cur.threads.map((t) => (t.id !== threadId ? t : was.undone ? withoutCompact(t) : { ...t, compact: stands })) }, out: was.at, changed: { kind: 'updated', threadId } };
  });
}

/** What his press on this thread's card would ask its agent to combine: why it asks nothing, or null. */
export async function compactAskStay(taskId: string, threadId: string, own: boolean, now: number = Date.now()): Promise<CompactSkip | null> {
  const file = await (await import('./threads-store.js')).readThreads(taskId);
  const t = file.threads.find((x) => x.id === threadId);
  return t ? compactPlan(t, sharedAnswers(file.threads), now, COMPACT_ASKED_MIN, own).why : 'no_thread';
}

/**
 * The memory of an Undo taken off a thread where it is spent (compactWithoutSpentUndo), decided again on
 * the file as it is under the node's lock. Nothing he sees changes (the memory is never drawn); the pages
 * are told as for every write of Walnut's own to the threads.
 */
async function dropSpentUndo(taskId: string, threadId: string, now: number): Promise<void> {
  if (homeWritesStopped()) return;
  const store = await import('./threads-store.js');
  const gone = await store.writeThreadsFor(taskId, (cur) => {
    const t = cur.threads.find((y) => y.id === threadId);
    const left = t && compactWithoutSpentUndo(t, compactParts(t, sharedAnswers(cur.threads), now));
    if (!t || left === t.compact) return { file: cur, out: false };
    return { file: { ...cur, threads: cur.threads.map((y) => (y.id === threadId ? (left ? { ...y, compact: left } : withoutCompact(y)) : y)) }, out: true, changed: { kind: 'swept' as const } };
  });
  if (gone) log.task.info('thread compact: the memory of an Undo is off, none of its replies is unread any more', { taskId, threads: [threadId] });
}

// A closing line such as "Source: this thread's own replies; not checked by me", to its end. A check Walnut had
// until 2026-12-23 asked nodes for it; one that still writes it has it taken off the words he reads. Only that
// form: a line with more on it (a path, a link) is left in his words.
const THREAD_SOURCE_LINE = '(^|\n|\\\\n|":")[ \\t>*_#|0-9.)-]*(sources?|\u6765\u6e90|\u51fa\u5904)[ \\t*_]*(\\([^)\n]*\\))?[ \\t*_]*(:|\uff1a| - )[ \\t*_]*this thread(.|\u2019)?s (own )?(earlier )?repl(y|ies)';
const THREAD_SOURCE_RE = new RegExp(`${THREAD_SOURCE_LINE}([ \\t]*([;,][ \\t]*not checked by me|\\([^)\\n]*\\)|\\.))*[ \\t]*(?=\\n|$)`, 'gi');
/**
 * A node's combined words without the source line that names the thread's own replies, and whether there was
 * one: it answered a check, not him, and the replies it names stay in the card's fold. Pure.
 */
export function withoutThreadSourceLine(text: string): { text: string; named: boolean } {
  let named = false;
  const out = text.replace(THREAD_SOURCE_RE, () => { named = true; return ''; }).trim();
  return { text: out, named };
}

/** The thread as a run sees it when a combined reply Walnut made by itself does not count (a node's own answer goes over it). */
function withoutAutoRecord(t: OrgThread): OrgThread {
  return t.compact?.auto && !t.compact.undone ? withoutCompact(t) : t;
}

/**
 * A node's "apart" (thread_compact): the thread's unread replies stay a box each, recorded as
 * the memory of an Undo is (undoneRecord), so Walnut's own run and the Organize key leave them apart
 * and only his own ask for this thread combines them. A combined reply Walnut made by itself is taken
 * off; one he asked for himself stays (`his`): only he takes it off. The replies an earlier Undo kept
 * apart stay in the memory. `none`: nothing on the thread to keep apart, or a leader switch stops writes.
 */
export async function keepApart(taskId: string, threadId: string, by: ThreadWriter, now: number = Date.now()): Promise<'apart' | 'none' | 'his'> {
  if (homeWritesStopped()) return 'none';
  const store = await import('./threads-store.js');
  const did = await store.writeThreadsFor(taskId, (cur): { file: ThreadsFile; out: 'apart' | 'none' | 'his'; changed?: { kind: 'updated'; threadId: string } } => {
    const t = cur.threads.find((y) => y.id === threadId);
    if (!t || t.closed) return { file: cur, out: 'none' };
    if (by !== 'human' && t.compact && !t.compact.undone && t.compact.by === 'human') return { file: cur, out: 'his' };
    const unread = compactParts(t, sharedAnswers(cur.threads), now);
    if (unread.length < 2) return { file: cur, out: 'none' };
    const at = new Date(now).toISOString();
    // A standing record's own parts are among the unread replies; what an earlier Undo kept apart stays in the memory.
    const record = undoneRecord({ text: '', parts: unread.map(partRef), at, by, apart: [...undoneRefs(t.compact)] }, at, by);
    return { file: { ...cur, threads: cur.threads.map((y) => (y.id === threadId ? { ...y, compact: record } : y)) }, out: 'apart', changed: { kind: 'updated', threadId } };
  });
  if (did === 'apart') log.task.info('thread compact: its node keeps the replies apart', { taskId, threadId, by });
  return did;
}

/** What an Undo did: the combined reply is off; the thread had none (or it was undone already); the record is not the one the caller saw. */
export type CompactUndo = 'undone' | 'none' | 'stale';

/**
 * Take a thread's combined reply off: its replies are separate again, and the record stays as the
 * memory of the Undo (undoneRecord). `at`: the time of the record the caller saw; when the stored
 * record is another one (Walnut combined more replies since), nothing changes and the answer is
 * `stale`, so a press on an old page never takes off a record he has not seen.
 */
export async function undoCompact(taskId: string, threadId: string, by: ThreadWriter, at?: string): Promise<CompactUndo> {
  const store = await import('./threads-store.js');
  // The answer's type is on the callback, not on the call: the guards that list Walnut's own writes find a call by its plain name.
  const did = await store.writeThreadsFor(taskId, (cur): { file: ThreadsFile; out: CompactUndo; changed?: { kind: 'updated'; threadId: string } } => {
    const t = cur.threads.find((y) => y.id === threadId);
    if (!t?.compact || t.compact.undone) return { file: cur, out: 'none' };
    if (at !== undefined && at !== t.compact.at) return { file: cur, out: 'stale' };
    const left = undoneRecord(t.compact, new Date().toISOString(), by);
    return { file: { ...cur, threads: cur.threads.map((y) => (y.id === threadId ? { ...y, compact: left } : y)) }, out: 'undone', changed: { kind: 'updated', threadId } };
  });
  if (did === 'undone') log.task.info('thread compact: undone', { taskId, threadId, by });
  return did;
}
