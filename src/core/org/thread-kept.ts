/**
 * The thread objects that are read only, so the pure readings of a thread (thread-view.ts
 * exchangesOf and cardHost, thread-answer-replaced.ts answerReplacedInRequests) may be kept per object across
 * reads, not only inside one read (thread-view.ts inViewMemo). Marked by whoever hands them out read
 * only, never by a reader:
 *   threads-store.ts handedOut     the store's shared parse (readThreads), one object per version
 *   node-view.ts                   a kept view's threads
 *   thread-popup.ts poppedRow      a row a lead lists of a task below it
 *   web useOrgThreads.ts redraw    the rows a node's lists draw: an update is a new row (2026-12-28: each press on a card
 *                                  drew the list 4 to 6 times, and each draw read every message of every thread again)
 * A write's copy (threads-store.ts mutateThreads, thread-requests-edit.ts) is never marked, so what a
 * write changes in place is read again each time. In a test run what is kept is frozen (the server
 * hands its freezer in: threads-store.ts), so a reader that changes it throws there. Browser-safe: no
 * import.
 */
const readOnly = new WeakSet<object>();
const lists = new WeakSet<readonly object[]>();

/** Each thread of a list handed out read only (marked once per list). */
export function markThreadsReadOnly(threads: readonly object[]): void {
  if (lists.has(threads)) return;
  lists.add(threads);
  for (const t of threads) readOnly.add(t);
}

/** One object handed out read only. */
export function markReadOnly(t: object): void {
  readOnly.add(t);
}

/** `t` was handed out read only: a reading of it may be kept with it. */
export const isReadOnlyThread = (t: object): boolean => readOnly.has(t);

/**
 * The switches handed in to the files whose readings are kept (a reader the server and the web each
 * hand in, as thread-answer-facts.ts setHoldingAckRead): each file registers its own, and a kept
 * reading is keyed on what they all answer now, with the switch epoch (thread-view.ts exchangesOf).
 * tests/core/org/thread-kept-switches-guard.test.ts fails on a handed-in switch left out.
 */
const switches: Array<() => unknown> = [];
export function keptReadsSwitch(read: () => unknown): void {
  switches.push(read);
}
/** What every registered switch answers now, as one key. */
export const keptSwitchesKey = (): string => switches.map((read) => String(read())).join('|');

let freeze: <T>(x: T) => T = (x) => x;
/** The server's freezer for what is kept (frozen-read.ts freezeReadForTests: a test run only). */
export function setKeptFreeze(fn: <T>(x: T) => T): void {
  freeze = fn;
}
/** What is kept, frozen in a test run. */
export const freezeKept = <T>(x: T): T => freeze(x);
