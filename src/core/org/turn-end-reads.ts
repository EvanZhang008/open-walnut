/**
 * The chat reads of thread-answers.ts that outlive the call that started them: a turn's read still
 * waiting out its settle after the result (`armed`; startThreadAnswers' stop() drops its own, as
 * topic-replies.ts does) and every read running. Kept under a globalThis key so a test's end drops
 * the waiting ones and waits out the running ones (tests/setup/turn-end-reads-end.ts): a read armed
 * by one test never runs in the next.
 *
 * 2026-12-15, reply-card-queued-questions-host.test.ts in a container batch at load 83: the last
 * turn of one test armed its read, which ran in the next test right after that test's first turn
 * and filed the answer that test checked was not filed yet.
 */
export interface TurnEndReads { armed: Set<ReturnType<typeof setTimeout>>; running: Set<Promise<unknown>> }

const KEY = Symbol.for('open-walnut.turnEndReads');

export const turnEndReads: TurnEndReads = ((globalThis as { [k: symbol]: TurnEndReads | undefined })[KEY] ??= { armed: new Set(), running: new Set() });

/** `work`, counted as running until it settles. */
export function keepRunning<T>(work: Promise<T>): Promise<T> {
  turnEndReads.running.add(work);
  void work.finally(() => turnEndReads.running.delete(work)).catch(() => {});
  return work;
}
