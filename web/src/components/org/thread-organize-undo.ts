/**
 * What a run of Organize changed that can be taken back (experiment threads_organize), and whether
 * each change still stands. Pure: the result panel (ThreadOrganizeResult.tsx) and the hooks that
 * write (useThreadOrganize.ts) read these and nothing else.
 *
 * A close is taken back only while it is still Organize's. Sequence that must not happen: Organize
 * closes a thread, he reopens it on its card and later closes it himself, the result is still open,
 * and "Undo all" reopens it against his own close. Two checks keep it from happening:
 *
 *   the server's   Reopen and Undo all go through the server's own check (api/org-organize.ts
 *                  reopenOrganizeClose): it reopens only a thread still closed by Organize at the
 *                  time the run's result holds for it, inside one locked write. A close the page has
 *                  not heard of yet (he closed it on his phone a second ago) is refused there, and
 *                  the row says the server's sentence and has no key (`refused`);
 *   the page's     each closed row is first read against the node's live list (`closeNowOf`), which
 *                  saves the call: reopened since, closed again since by him or by anyone else,
 *                  merged or moved, the row says so, has no key, and "Undo all" leaves it. WHO
 *                  closed it is the shared rule's answer (src/core/org/thread-closed-by.ts closedBy),
 *                  never a copy here.
 *
 * The list follows the server a moment after a step answers, so an open thread alone does not say
 * "reopened": the run remembers which of its closes the list HAS shown as Organize's (`saw`, with
 * the close's time), and only one seen closed and now open was reopened.
 *
 * An Undo of a compact names the record the run wrote (`at`), so a newer record he or Walnut wrote
 * since is never taken off: the server refuses it (409 `stale`) and the row says so, with no key.
 */
import type { OrganizeResults } from '@/api/org-organize';
import { closedBy } from '../../../../src/core/org/thread-closed-by';
import { countOf, type CloseNow, type StepDone } from './thread-organize-model';
import { doneOf, runBusy, type DoneReader, type OrganizeRun, type UndoMark } from './thread-organize-run';

export const compactKey = (thread: string): string => `compact:${thread}`;
export const closeKey = (thread: string): string => `close:${thread}`;

/** A thread of the node's list, as far as a close is read (the fields the shared closed-by rule reads). */
export interface LiveThread {
  id: string;
  closed?: { settled?: string; by?: string; at?: string; reacted?: boolean; onHisWord?: unknown };
  movedTo?: unknown;
  mergedInto?: unknown;
}

/** One compact of the run: `at` names the record it wrote (none from a server before it answered one). */
export interface CompactChange { thread: string; title: string; parts: number; at?: string }
/** One close of the run: `at` is the close's time, which its Reopen names. */
export interface CloseChange { thread: string; title: string; why: string; at?: string }

/** The page's copy of a thread as the shared rule reads it: the same fields, which the page's types name on their own. */
const forRule = (t: LiveThread): Parameters<typeof closedBy>[0] => t as unknown as Parameters<typeof closedBy>[0];

const closeResult = (s: OrganizeRun): OrganizeResults['close'] | undefined => s.steps.find((x) => x.id === 'close' && x.status === 'done')?.result as OrganizeResults['close'] | undefined;

/** The changes of the result that can be taken back, each with its mark. Pure. */
export function undoable(s: OrganizeRun): { compacts: CompactChange[]; closes: CloseChange[]; kept: Array<{ thread: string; title: string; why: string }> } {
  const compact = s.steps.find((x) => x.id === 'compact' && x.status === 'done')?.result as OrganizeResults['compact'] | undefined;
  const close = closeResult(s);
  return {
    compacts: compact && !('off' in compact) ? compact.compacted.map((c) => ({ thread: c.thread, title: c.title, parts: c.parts, ...(c.at ? { at: c.at } : {}) })) : [],
    closes: close?.closed ?? [],
    kept: close?.kept ?? [],
  };
}

/** A time the list or the result gave for a close (`saw` keeps the word "seen" for a close the list showed with no time). */
const timeOf = (at: string | undefined): string | undefined => (at && at !== 'seen' ? at : undefined);

/**
 * The time of this run's close of `thread`: what the step answered, else what the list showed when it
 * first read the close as Organize's. Undefined: neither says (a server from before the row's `at`,
 * and a list that has not caught up). Pure.
 */
export function closeAtOf(s: OrganizeRun, thread: string): string | undefined {
  return timeOf(undoable(s).closes.find((c) => c.thread === thread)?.at) ?? timeOf(s.saw[thread]);
}

/** Whether the close of `thread` by this run is still Organize's, as the node's live list reads it. Pure. */
export function closeNowOf(s: OrganizeRun, thread: string, live: readonly LiveThread[] | null | undefined): CloseNow {
  const t = live?.find((x) => x.id === thread);
  // Not in the list he holds: nothing says the close changed.
  if (!t) return 'organize';
  // Who closed it, by the one rule every door reads (null: open).
  const by = closedBy(forRule(t));
  // Merged into another thread or moved to another node since: it lives there now, nothing here reopens it.
  if (by === 'gone') return t.mergedInto ? 'merged' : 'moved';
  // Open: reopened, once the list had shown Organize's close; before that, the list has not caught up.
  if (by === null) return s.saw[thread] ? 'reopened' : 'organize';
  // Still Organize's close, and the one this run made (another run's close since has another time).
  const mine = closeAtOf(s, thread);
  if (t.closed?.settled === 'organize' && (!mine || !t.closed.at || t.closed.at === mine)) return 'organize';
  return by === 'him' ? 'yours' : 'other';
}

/** The closes of this run the live list shows as Organize's and the run has not recorded yet, with each close's time; null: none. Pure. */
export function newlySeen(s: OrganizeRun, live: readonly LiveThread[] | null | undefined): Record<string, string> | null {
  if (!live) return null;
  const mine = new Set(undoable(s).closes.map((c) => c.thread));
  const fresh = live.filter((t) => mine.has(t.id) && !(t.id in s.saw) && t.closed?.settled === 'organize');
  return fresh.length ? Object.fromEntries(fresh.map((t) => [t.id, t.closed?.at || 'seen'])) : null;
}

/** The server refused to take this change back (the close is no longer Organize's, the replies were combined again): its words, or null. Pure. */
export function refusedWords(mark: UndoMark | undefined): string | null {
  return typeof mark === 'object' && 'refused' in mark ? mark.refused : null;
}

/** What "Undo all" would still take back now: not taken back yet, none on its way, none the server refused, and a close only while it is Organize's. Pure. */
export function undoLeft(s: OrganizeRun, live?: readonly LiveThread[] | null): { compacts: string[]; closes: string[] } {
  const u = undoable(s);
  const open = (key: string): boolean => s.undo[key] !== 'done' && s.undo[key] !== 'busy' && refusedWords(s.undo[key]) === null;
  return {
    compacts: u.compacts.map((c) => c.thread).filter((t) => open(compactKey(t))),
    closes: u.closes.map((c) => c.thread).filter((t) => open(closeKey(t)) && closeNowOf(s, t, live) === 'organize'),
  };
}

/** The node's merges as the page holds them: its live list (null: not read yet) and the pairs he split back since the run started, by key ("from>into"). */
export interface MergesNow { rows: readonly ListedPair[] | null; split: readonly string[] }

/** What is left of a step's change (`left` of `of` still stand): its words as they are now, marked undone in whole or in part. Pure. */
function leftOf(d: StepDone, of: number, left: number, gone: string, part: string): StepDone {
  if (left >= of) return d;
  return left > 0 ? { ...d, words: part, undone: 'part' } : { ...d, words: gone, undone: 'all' };
}

/**
 * What each finished step did as it stands NOW, the ONE reader of it: the panel's head, each step's
 * row and both check marks read this (ThreadOrganizeRun.tsx), never the step's answer alone. While
 * all of a step's change stands, the step's own words; once some of it was taken back (Undo, Reopen,
 * Undo all, or a thread he reopened on its card), what still stands and how much went back; once all
 * of it went back, that it was undone. 2026-12-23: after "Undo all" the head still said "Combined 2
 * replies into 1." under its check mark, and only "Nothing is left to undo." said otherwise.
 *
 * The merges the run proposed read the same way, from the node's live list (`merges`; none read yet:
 * what the step answered): proposed while none was applied, how many he applied, and how many of
 * those he split back since (the same day: the head still said "1 merge proposed." after a Split
 * back). Pure.
 */
export function doneNow(s: OrganizeRun, live?: readonly LiveThread[] | null, merges?: MergesNow): DoneReader {
  return (step) => {
    const d = doneOf(step);
    if (!d || d.quiet) return d;
    const u = undoable(s);
    if (step.id === 'compact') {
      const stand = u.compacts.filter((c) => s.undo[compactKey(c.thread)] !== 'done');
      const parts = (rows: readonly CompactChange[]): number => rows.reduce((n, c) => n + c.parts, 0);
      const back = u.compacts.length - stand.length;
      return leftOf(d, u.compacts.length, stand.length,
        `Undone: ${countOf(parts(u.compacts), 'reply is', 'replies are')} separate again`,
        `Combined ${countOf(parts(stand), 'reply', 'replies')} into ${stand.length} · ${back} undone`);
    }
    if (step.id === 'close') {
      // Open again: reopened from here, or on its card since (closeNowOf).
      const stand = u.closes.filter((c) => s.undo[closeKey(c.thread)] !== 'done' && closeNowOf(s, c.thread, live) !== 'reopened');
      const back = u.closes.length - stand.length;
      return leftOf(d, u.closes.length, stand.length,
        `Undone: ${countOf(u.closes.length, 'thread is', 'threads are')} open again`,
        `Closed ${countOf(stand.length, 'thread', 'threads')} · ${back} reopened`);
    }
    if (step.id === 'merge' && merges?.rows) {
      const mine = (step.result as OrganizeResults['merge']).proposals.map((p) => `${p.from.id}>${p.into.id}`);
      const merged = new Set(merges.rows.filter((x) => x.status === 'merged').map((x) => `${x.pair.from}>${x.pair.into}`));
      const applied = mine.filter((k) => merged.has(k)).length;
      // Split back and not applied again: two threads once more, whether or not the pair is proposed anew.
      const back = mine.filter((k) => !merged.has(k) && merges.split.includes(k)).length;
      if (!applied && !back) return d;
      const n = countOf(mine.length, 'merge', 'merges');
      if (applied === mine.length) return { ...d, words: `${n} applied` };
      if (back === mine.length) return { ...d, words: `${n} split back`, undone: 'all' };
      const parts = [...(applied ? [`${applied} applied`] : []), ...(back ? [`${back} split back`] : [])];
      return { ...d, words: `${d.words} · ${parts.join(' · ')}`, ...(back ? { undone: 'part' as const } : {}) };
    }
    return d;
  };
}

/** What a compact row says when the server refused its Undo: a newer record stands in its place. English UI text. */
export const COMPACT_AGAIN_WORDS = 'Combined again since: not undone';

/**
 * A request of THIS run went out, all or part of it (nothing takes it back): one handed to its
 * session, or one recorded as asked whose hand-over is not confirmed. A run that sent nothing because
 * another run asked the same cards within the hour (`already` with no row of its own) sent no
 * request. Pure.
 */
export function requestSent(s: OrganizeRun): boolean {
  const step = s.steps.find((x) => x.id === 'stale');
  const r = (step?.status === 'done' ? step.result : step?.before) as OrganizeResults['stale'] | undefined;
  return !!r && (r.sent.length > 0 || (r.unsure?.length ?? 0) > 0);
}

/** The proposals the merge step answered (the node's live list, once read, is what the page counts: useThreadOrganizeMerges.ts). Pure. */
export function proposalsOf(s: OrganizeRun): number {
  const r = s.steps.find((x) => x.id === 'merge' && x.status === 'done')?.result as OrganizeResults['merge'] | undefined;
  return r?.proposals.length ?? 0;
}

/** A pair of the node's merge list, as far as it is counted (useThreadOrganizeMerges.ts MergeRow). */
export interface ListedPair { status: 'proposed' | 'merged'; pair: { from: string; into: string } }

/**
 * The merges of THIS run that "Undo all" leaves: the pairs its merge step proposed that are still
 * listed (`proposed`) and the ones of them he applied (`merged`), read from the node's live list.
 * A pair an earlier run proposed, or one he merged before, is not this run's and is not counted.
 * `rows` null: the list was not read yet, so what the step answered, none of it applied. Pure.
 */
export function runMerges(s: OrganizeRun, rows: readonly ListedPair[] | null): { proposed: number; merged: number } {
  const r = s.steps.find((x) => x.id === 'merge' && x.status === 'done')?.result as OrganizeResults['merge'] | undefined;
  if (!r?.proposals.length) return { proposed: 0, merged: 0 };
  if (!rows) return { proposed: r.proposals.length, merged: 0 };
  const mine = new Set(r.proposals.map((p) => `${p.from.id}>${p.into.id}`));
  const of = (status: ListedPair['status']): number => rows.filter((x) => x.status === status && mine.has(`${x.pair.from}>${x.pair.into}`)).length;
  return { proposed: of('proposed'), merged: of('merged') };
}

/** The panel holds the node's merges: the run read them (its step ended, with an answer or with it lost), or he opened them. Pure. */
export function readsMerges(s: OrganizeRun): boolean {
  return s.kind === 'review' || s.merges || s.steps.some((x) => x.id === 'merge' && x.status === 'done');
}

/** Closes of this run that took an Outdated mark off their thread: a Reopen does not bring it back. Pure. */
export function outdatedDropped(s: OrganizeRun): number {
  return closeResult(s)?.outdatedDropped ?? 0;
}

/** The title of the question a new run asks while the last result still holds changes he could undo. English UI text. */
export const REPLACE_TITLE = 'Start a new run?';

/**
 * What a new run takes away: the result shown is replaced, and with it the rows that undo what the
 * last run changed. Null when nothing would be lost (no result, a run on its way, nothing left to
 * undo): then a new run starts with no question. The changes themselves stay either way. Pure.
 */
export function replaceWords(s: OrganizeRun | null, live?: readonly LiveThread[] | null): string | null {
  if (!s || runBusy(s)) return null;
  const left = undoLeft(s, live);
  const can = [
    ...(left.compacts.length ? [countOf(left.compacts.length, 'compact', 'compacts')] : []),
    ...(left.closes.length ? [countOf(left.closes.length, 'close', 'closes')] : []),
  ];
  if (!can.length) return null;
  return `The undo rows of the last one go: ${can.join(' and ')} could still be undone here. What it changed stays as it is.`;
}
